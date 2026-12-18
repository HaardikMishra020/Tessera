import { Inject, Injectable } from '@nestjs/common';
import {
  ConflictError,
  createEvent,
  createTenantContext,
  DomainError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
  type PermissionRegistry,
  type TenantContext,
} from '@tessera/core';
import {
  AiGenerationRepository,
  EntityTypeRepository,
  PgAuditWriter,
  PgOutboxAppender,
  tenantScope,
  type AiGenerationRow,
  type AiGenerationStatus,
  type DatabaseHandle,
  type TenantTransaction,
} from '@tessera/db';
import {
  proposalEditSchema,
  type Proposal,
  type ProposalIssue,
  type ProposalObjectKind,
} from '@tessera/schemas';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service';
import { ConfigService } from '../config/config.service';
import { DATABASE } from '../database/database.module';
import { EntityTypesService } from '../entity-types/entity-types.service';
import { ParsersService } from '../parsers/parsers.service';
import { SemanticService } from '../semantic/semantic.service';
import {
  AssistantService,
  storedValidation,
  toView,
  type ApprovalError,
  type ProposalView,
  type StoredValidation,
} from './assistant.service';
import type { ProposedObjectOutcome } from './proposal-validator';

export const MAX_REJECTION_REASON = 2000;

/** `POST /assistant/proposals/:id/reject` (R6.17). */
export const rejectBodySchema = z.object({
  reason: z.string().trim().max(MAX_REJECTION_REASON).optional(),
});

/** One object an approval created, as stored in `ai_generations.created_objects` (R6.16). */
export interface CreatedObject {
  index: number;
  kind: ProposalObjectKind;
  key: string;
  action: 'create' | 'update';
  /** The row id for an entity type or a parser; definitions and pages are known by their key. */
  id: string | null;
  /** The entity type, definition or parser version, or the page's draft version, it now has. */
  version: number;
  /** A mapping's source. */
  sourceId?: string;
}

/** The permission a person needs to create each kind of object by hand. */
const OBJECT_PERMISSION: Readonly<Record<ProposalObjectKind, string>> = {
  entity_type: 'entity_types.manage',
  metric: 'semantic.manage',
  dimension: 'semantic.manage',
  page: 'pages.edit',
  mapping: 'sources.manage',
};

/** Entity types first, then what reads them: dimensions, aggregate metrics, formulas, pages. */
function creationOrder(object: Proposal['objects'][number]): number {
  switch (object.kind) {
    case 'entity_type':
      return 0;
    case 'dimension':
      return 1;
    case 'metric':
      return 'formula' in object.document ? 3 : 2;
    case 'page':
      return 4;
    case 'mapping':
      return 5;
  }
}

function keyOf(object: Proposal['objects'][number]): string {
  return object.kind === 'mapping' ? object.document.entityType : object.document.key;
}

const REVIEWABLE: readonly AiGenerationStatus[] = ['proposed', 'invalid'];

/**
 * The approval queue (Spec 06, R6.14 to R6.17; ADR 0006). A reviewer holding `ai.approve` edits a
 * proposal (validated again exactly as generation validates it), approves it or rejects it with a
 * reason. Approval creates every object as a draft through the services a person uses, inside one
 * transaction: the services run as an AI actor acting for the approver, so their history and audit
 * rows say "AI" and name the approver, and a page version also names the proposal. If any object
 * fails, nothing is kept and the proposal stays `proposed` with the error. Nothing is published:
 * a page stays a draft until a person publishes it, and the configuration service refuses to
 * publish for an AI actor. No review step is ever taken by an AI actor.
 */
@Injectable()
export class ProposalReviewService {
  private readonly permissions: PermissionRegistry;

  constructor(
    @Inject(DATABASE) private readonly database: DatabaseHandle,
    @Inject(AuthService) auth: AuthService,
    @Inject(AssistantService) private readonly assistant: AssistantService,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(EntityTypesService) private readonly entityTypes: EntityTypesService,
    @Inject(SemanticService) private readonly semantic: SemanticService,
    @Inject(ParsersService) private readonly parsers: ParsersService,
  ) {
    this.permissions = auth.registry;
  }

  /** R6.15: replaces a `proposed` or `invalid` proposal's objects and validates them again. */
  async edit(ctx: TenantContext, id: string, body: unknown): Promise<ProposalView> {
    this.authorise(ctx);
    const parsed = proposalEditSchema.safeParse(body);
    if (!parsed.success)
      throw new ValidationError(
        'Invalid proposal edit',
        parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      );
    const row = await this.load(ctx, id);
    this.requireStatus(row, REVIEWABLE, 'edited');
    // A mapping is checked on the source's raw records, which only source managers may read.
    if (row.kind === 'mapping') this.permissions.require(ctx, 'sources.manage');
    const result = await this.assistant.revalidate(ctx, row, parsed.data.proposal);
    const status: AiGenerationStatus = result.validation.valid ? 'proposed' : 'invalid';
    const updated = await tenantScope(this.database.db, ctx, async (tx) => {
      const next = await new AiGenerationRepository(tx, ctx.tenantId).update(
        id,
        { output: result.stored, validation: result.validation, status },
        REVIEWABLE,
      );
      if (!next) throw this.reviewedMeanwhile(id);
      await new PgAuditWriter(tx).write(ctx, {
        action: 'ai.edit',
        targetType: 'ai_generation',
        targetId: id,
        before: { status: row.status, proposal: row.output },
        after: {
          status,
          proposal: result.stored,
          issues: result.validation.issues.length,
        },
      });
      await new PgOutboxAppender(tx).append(
        createEvent(ctx, 'ai.proposal_edited', { generationId: id, kind: row.kind, status }),
      );
      return next;
    });
    return toView(updated);
  }

  /**
   * R6.16: creates every object of a `proposed` proposal as a draft in one transaction. The
   * proposal is validated again first, against the configuration as it is now; each object is then
   * written with the action the reviewer saw (`create` fails if the object appeared meanwhile).
   */
  async approve(ctx: TenantContext, id: string): Promise<ProposalView> {
    this.authorise(ctx);
    if (ctx.actorId === null)
      throw new ForbiddenError('A proposal is approved by a person', {
        permission: 'ai.approve',
        tenantId: ctx.tenantId,
      });
    const row = await this.load(ctx, id);
    this.requireStatus(row, ['proposed'], 'approved');
    const kinds = new Set(
      ((row.output as Proposal | null)?.objects ?? []).map((o) => OBJECT_PERMISSION[o.kind]),
    );
    if (row.kind === 'mapping') kinds.add('sources.manage');
    for (const permission of kinds) this.permissions.require(ctx, permission);

    const checked = await this.assistant.revalidate(ctx, row, row.output);
    if (!checked.proposal) {
      const failure = new ValidationError(
        'The proposal no longer validates against the configuration',
        checked.validation.issues,
      );
      await this.recordFailure(ctx, row, failure, null, checked.validation.issues);
      throw failure;
    }
    const proposal = checked.proposal;
    const reviewed = new Map(
      storedValidation(row.validation).objects.map((o): [number, ProposedObjectOutcome] => [
        o.index,
        o,
      ]),
    );
    const current = new Map(checked.validation.objects.map((o) => [o.index, o]));
    // The services act as the assistant on behalf of the approver (R6.16).
    const ai = createTenantContext({
      tenantId: ctx.tenantId,
      actorType: 'ai',
      actorId: ctx.actorId,
      permissions: ctx.permissions,
      correlationId: ctx.correlationId,
    });
    const ordered = proposal.objects
      .map((object, index) => ({ object, index }))
      .sort((a, b) => creationOrder(a.object) - creationOrder(b.object) || a.index - b.index);

    // The object being written when the transaction failed; read after the rollback.
    const progress: { failing: ApprovalError['object'] } = { failing: null };
    try {
      const approved = await tenantScope(this.database.db, ctx, async (tx) => {
        const repo = new AiGenerationRepository(tx, ctx.tenantId);
        const locked = await repo.byIdForUpdate(id);
        if (!locked) throw new NotFoundError('Proposal', id);
        this.requireStatus(locked, ['proposed'], 'approved');
        const created: CreatedObject[] = [];
        for (const { object, index } of ordered) {
          const key = keyOf(object);
          progress.failing = { index, kind: object.kind, key };
          const action = reviewed.get(index)?.action ?? current.get(index)?.action ?? 'create';
          created.push({
            index,
            kind: object.kind,
            key,
            action,
            ...(await this.create(tx, ai, object, action, id)),
          });
        }
        progress.failing = null;
        created.sort((a, b) => a.index - b.index);
        const validation = storedValidation(locked.validation);
        delete validation.approvalError;
        const next = await repo.update(
          id,
          {
            status: 'approved',
            validation,
            reviewedBy: ctx.actorId,
            reviewedAt: new Date(),
            createdObjects: created,
          },
          ['proposed'],
        );
        if (!next) throw this.reviewedMeanwhile(id);
        await new PgAuditWriter(tx).write(ctx, {
          action: 'ai.approve',
          targetType: 'ai_generation',
          targetId: id,
          before: { status: locked.status },
          after: {
            status: 'approved',
            requestedBy: { type: locked.requesterType, id: locked.requestedBy },
            approvedBy: ctx.actorId,
            createdObjects: created,
          },
        });
        await new PgOutboxAppender(tx).append(
          createEvent(ctx, 'ai.proposal_approved', {
            generationId: id,
            kind: locked.kind,
            objects: created.map(({ kind, key, action }) => ({ kind, key, action })),
          }),
        );
        return next;
      });
      return toView(approved);
    } catch (e) {
      if (!(e instanceof DomainError)) throw e;
      // A proposal someone else reviewed meanwhile is left as they left it.
      if (e instanceof ConflictError && e.details?.['generationId'] === id) throw e;
      const object = progress.failing;
      const found = (e.details?.['issues'] ?? []) as ProposalIssue[];
      const issues = object
        ? found.map((i) => ({
            path: ['objects', object.index, 'document', i.path].filter((p) => p !== '').join('.'),
            message: i.message,
          }))
        : found;
      await this.recordFailure(ctx, row, e, object, issues);
      throw new DomainError(
        e.code,
        object
          ? `Approval rolled back: ${object.kind} ${object.key}: ${e.message}`
          : `Approval rolled back: ${e.message}`,
        e.status,
        { ...e.details, object, issues },
      );
    }
  }

  /** R6.17: a `proposed` or `invalid` proposal is rejected with an optional reason. */
  async reject(ctx: TenantContext, id: string, body: unknown): Promise<ProposalView> {
    this.authorise(ctx);
    const parsed = rejectBodySchema.safeParse(body ?? {});
    if (!parsed.success)
      throw new ValidationError(
        'Invalid rejection',
        parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      );
    const reason = parsed.data.reason ? parsed.data.reason : null;
    const row = await this.load(ctx, id);
    this.requireStatus(row, REVIEWABLE, 'rejected');
    const updated = await tenantScope(this.database.db, ctx, async (tx) => {
      const next = await new AiGenerationRepository(tx, ctx.tenantId).update(
        id,
        { status: 'rejected', reviewedBy: ctx.actorId, reviewedAt: new Date(), reason },
        REVIEWABLE,
      );
      if (!next) throw this.reviewedMeanwhile(id);
      await new PgAuditWriter(tx).write(ctx, {
        action: 'ai.reject',
        targetType: 'ai_generation',
        targetId: id,
        before: { status: row.status },
        after: { status: 'rejected', reason },
      });
      await new PgOutboxAppender(tx).append(
        createEvent(ctx, 'ai.proposal_rejected', { generationId: id, kind: row.kind }),
      );
      return next;
    });
    return toView(updated);
  }

  /** One object through the service a person would use, inside the approval's transaction. */
  private async create(
    tx: TenantTransaction,
    ai: TenantContext,
    object: Proposal['objects'][number],
    action: 'create' | 'update',
    generationId: string,
  ): Promise<Pick<CreatedObject, 'id' | 'version' | 'sourceId'>> {
    switch (object.kind) {
      case 'entity_type': {
        if (action === 'create') {
          const row = await this.entityTypes.createIn(tx, ai, object.document);
          return { id: row.id, version: row.version };
        }
        const existing = await new EntityTypeRepository(tx, ai.tenantId).byKey(object.document.key);
        if (!existing) throw new NotFoundError('Entity type', object.document.key);
        const row = await this.entityTypes.updateIn(
          tx,
          ai,
          object.document.key,
          object.document,
          existing.version,
        );
        return { id: row.id, version: row.version };
      }
      case 'metric':
      case 'dimension': {
        // Expecting version 0 makes a create fail if the definition appeared since the review.
        const view = await this.semantic.saveIn(
          tx,
          ai,
          object.kind,
          object.document.key,
          object.document,
          action === 'create' ? 0 : null,
        );
        return { id: null, version: view.version };
      }
      case 'page': {
        const view = await this.config.saveDraftIn(
          tx,
          ai,
          'page',
          object.document.key,
          object.document,
          action === 'create' ? 0 : null,
          generationId,
        );
        return { id: null, version: view.version };
      }
      case 'mapping': {
        const parser = await this.parsers.saveMappingIn(tx, ai, object.sourceId, object.document);
        return { id: parser.id, version: parser.version, sourceId: object.sourceId };
      }
    }
  }

  /** Keeps the proposal `proposed` and stores why its approval was rolled back, with an audit row. */
  private async recordFailure(
    ctx: TenantContext,
    row: AiGenerationRow,
    error: DomainError,
    object: ApprovalError['object'],
    issues: ProposalIssue[],
  ): Promise<void> {
    await tenantScope(this.database.db, ctx, async (tx) => {
      const repo = new AiGenerationRepository(tx, ctx.tenantId);
      const current = await repo.byIdForUpdate(row.id);
      if (!current || current.status !== 'proposed') return;
      const approvalError: ApprovalError = {
        code: error.code,
        message: error.message,
        object,
        issues,
        at: new Date().toISOString(),
      };
      const validation: StoredValidation = {
        ...storedValidation(current.validation),
        approvalError,
      };
      await repo.update(row.id, { validation }, ['proposed']);
      await new PgAuditWriter(tx).write(ctx, {
        action: 'ai.approve_failed',
        targetType: 'ai_generation',
        targetId: row.id,
        after: { code: error.code, message: error.message, object, issues: issues.length },
      });
    });
  }

  /** `ai.approve`, and never an AI actor whatever permissions it carries (R6.14, ADR 0006). */
  private authorise(ctx: TenantContext): void {
    if (ctx.actorType === 'ai')
      throw new ForbiddenError('AI proposals are never reviewed by AI', {
        permission: 'ai.approve',
        tenantId: ctx.tenantId,
      });
    this.permissions.require(ctx, 'ai.approve');
  }

  private async load(ctx: TenantContext, id: string): Promise<AiGenerationRow> {
    if (!z.uuid().safeParse(id).success) throw new NotFoundError('Proposal', id);
    const row = await tenantScope(this.database.db, ctx, (tx) =>
      new AiGenerationRepository(tx, ctx.tenantId).byId(id),
    );
    if (!row) throw new NotFoundError('Proposal', id);
    return row;
  }

  private requireStatus(
    row: AiGenerationRow,
    allowed: readonly AiGenerationStatus[],
    verb: string,
  ): void {
    if (!allowed.includes(row.status))
      throw new ConflictError(
        `A ${row.status} proposal cannot be ${verb}; only ${allowed.join(' or ')} ones can`,
        { generationId: row.id, status: row.status },
      );
  }

  private reviewedMeanwhile(id: string): ConflictError {
    return new ConflictError('The proposal was reviewed by someone else', { generationId: id });
  }
}
