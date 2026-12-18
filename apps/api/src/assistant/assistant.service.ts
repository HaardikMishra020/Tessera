import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  AiLimitExceeded,
  AiOutputInvalid,
  AiProviderError,
  AiRefusal,
  createEvent,
  type DomainError,
  MASKED,
  NotFoundError,
  ValidationError,
  type AiGateway,
  type LoadedModule,
  type PermissionRegistry,
  type TenantContext,
  type TenantModuleRegistry,
} from '@tessera/core';
import {
  AiGenerationRepository,
  AiUsageRepository,
  ConfigObjectRepository,
  DataSourceRepository,
  EntityTypeRepository,
  IngestionRepository,
  PgAuditWriter,
  PgOutboxAppender,
  readCurrencySettings,
  SemanticDefinitionRepository,
  tenantScope,
  type AiGenerationRow,
  type AiGenerationStatus,
  type DatabaseHandle,
  type DataSourceRow,
  type EntityTypeRow,
  type TenantTransaction,
} from '@tessera/db';
import {
  checkProposal,
  decodeProposalWire,
  generationRequestSchema,
  PROPOSAL_KIND_OBJECTS,
  PROPOSAL_STATUSES,
  PROPOSAL_KINDS,
  proposalWireSchema,
  type DecodedProposal,
  type GenerationRequest,
  type Proposal,
  type ProposalIssue,
  type ProposalKind,
  type ProposalStatus,
} from '@tessera/schemas';
import { z } from 'zod';
import { AI_GATEWAY } from '../ai/ai.module';
import { AuthService } from '../auth/auth.service';
import { ConfigService } from '../config/config.service';
import { DATABASE } from '../database/database.module';
import { ParsersService, type MappingPreview } from '../parsers/parsers.service';
import {
  LOADED_MODULES,
  TENANT_MODULE_REGISTRY,
  tenantContributions,
} from '../tenant-modules/module-registry.module';
import {
  configContext,
  configInstruction,
  mappingContext,
  mappingInstruction,
  PROPOSAL_SCHEMA_NAME,
  sampleRecords,
  widgetTypesFor,
  type BuiltContext,
} from './generation-context';
import {
  validateAgainstTenant,
  type ProposedObjectOutcome,
  type TenantConfigState,
} from './proposal-validator';

/** The validation result stored with a proposal and shown to the approver (R6.11). */
export interface ProposalValidation {
  valid: boolean;
  issues: ProposalIssue[];
  /**
   * Findings that do not block approval: sample records a proposed mapping would reject, for
   * example because a referenced record does not exist yet.
   */
  warnings: ProposalIssue[];
  /** What each object would do on approval. */
  objects: ProposedObjectOutcome[];
  /** A mapping proposal's dry run on the source's sample records (R6.18). */
  mappingPreview?: MappingPreview;
}

/** One proposal as the API serves it (`GET /assistant/proposals/:id`). */
export interface ProposalView {
  id: string;
  kind: ProposalKind;
  purpose: AiGenerationRow['purpose'];
  status: ProposalStatus;
  instruction: string;
  sourceId: string | null;
  entityType: string | null;
  /** The proposal; for an invalid one, what could be decoded; null when the gateway gave nothing. */
  proposal: Proposal | DecodedProposal | null;
  validation: ProposalValidation;
  /** What the platform sent as context, summarised (never the samples themselves). */
  contextSummary: Record<string, unknown>;
  error: { code: string; message: string } | null;
  /** Why the last approval failed and was rolled back; the proposal stayed `proposed` (T6.5). */
  approvalError: ApprovalError | null;
  provider: string | null;
  model: string | null;
  attempts: number;
  usageId: string | null;
  requestedBy: { type: AiGenerationRow['requesterType']; id: string | null };
  reviewedBy: string | null;
  reviewedAt: string | null;
  /** The reviewer's reason for a rejection (R6.17). */
  reason: string | null;
  /** What an approval created, as drafts (`CreatedObject[]`); null until approved. */
  createdObjects: unknown;
  createdAt: string;
  updatedAt: string;
}

/** One line of the queue (`GET /assistant/proposals`). */
export interface ProposalSummary {
  id: string;
  kind: ProposalKind;
  status: ProposalStatus;
  instruction: string;
  objects: Array<{ kind: string; key: string; action: 'create' | 'update' }>;
  issueCount: number;
  requestedBy: { type: AiGenerationRow['requesterType']; id: string | null };
  createdAt: string;
}

export const listQuerySchema = z.object({
  status: z.enum(PROPOSAL_STATUSES).optional(),
  kind: z.enum(PROPOSAL_KINDS).optional(),
});

const SECRET_TOKEN = /enc:v1:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+:/;

/** Why the last approval of a proposal failed and was rolled back (T6.5); cleared by an edit. */
export interface ApprovalError {
  code: string;
  message: string;
  /** The object whose creation failed, when one did. */
  object: { index: number; kind: string; key: string } | null;
  issues: ProposalIssue[];
  at: string;
}

export interface StoredValidation extends ProposalValidation {
  error?: { code: string; message: string };
  approvalError?: ApprovalError;
}

export function storedValidation(value: unknown): StoredValidation {
  const v = (value ?? {}) as Partial<StoredValidation>;
  return {
    valid: v.valid === true,
    issues: Array.isArray(v.issues) ? v.issues : [],
    warnings: Array.isArray(v.warnings) ? v.warnings : [],
    objects: Array.isArray(v.objects) ? v.objects : [],
    ...(v.mappingPreview ? { mappingPreview: v.mappingPreview } : {}),
    ...(v.error ? { error: v.error } : {}),
    ...(v.approvalError ? { approvalError: v.approvalError } : {}),
  };
}

export function toView(row: AiGenerationRow): ProposalView {
  const { error, approvalError, ...validation } = storedValidation(row.validation);
  return {
    id: row.id,
    kind: row.kind,
    purpose: row.purpose,
    status: row.status,
    instruction: row.instruction,
    sourceId: row.sourceId,
    entityType: row.entityType,
    proposal: (row.output ?? null) as ProposalView['proposal'],
    validation,
    contextSummary: (row.contextSummary ?? {}) as Record<string, unknown>,
    error: row.errorCode ? { code: row.errorCode, message: error?.message ?? row.errorCode } : null,
    approvalError: approvalError ?? null,
    provider: row.provider,
    model: row.model,
    attempts: row.attempts,
    usageId: row.usageId,
    requestedBy: { type: row.requesterType, id: row.requestedBy },
    reviewedBy: row.reviewedBy,
    reviewedAt: row.reviewedAt?.toISOString() ?? null,
    reason: row.reason,
    createdObjects: row.createdObjects ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toSummary(row: AiGenerationRow): ProposalSummary {
  const validation = storedValidation(row.validation);
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    instruction: row.instruction,
    objects: validation.objects.map(({ kind, key, action }) => ({ kind, key, action })),
    issueCount: validation.issues.length,
    requestedBy: { type: row.requesterType, id: row.requestedBy },
    createdAt: row.createdAt.toISOString(),
  };
}

/** Everything one generation request needs, read inside the tenant scope before the model call. */
interface Prepared {
  purpose: AiGenerationRow['purpose'];
  instruction: string;
  context: BuiltContext;
  state: TenantConfigState;
  source: DataSourceRow | null;
  target: EntityTypeRow | null;
  sampleRunId: string | null;
}

/** What the model's last attempt decoded to, kept so an invalid proposal can still be stored. */
interface Attempt {
  decoded: DecodedProposal | null;
  proposal: Proposal | null;
  objects: ProposedObjectOutcome[];
}

/**
 * The configuration assistant (Spec 06, R6.9 to R6.13, R6.18; ADR 0006). A request assembles a
 * context from the tenant's own configuration only, asks the AI gateway for a proposal in the wire
 * shape, decodes it and validates it with the configuration schemas and the same checks a human
 * save runs, retrying once with the problems (the gateway's retry), and stores the result in
 * `ai_generations` as `proposed`, `invalid` or `failed` with its audit row and event. Nothing is
 * written to configuration here: an approved proposal becomes drafts in the approval queue (T6.5).
 */
@Injectable()
export class AssistantService {
  private readonly permissions: PermissionRegistry;

  constructor(
    @Inject(DATABASE) private readonly database: DatabaseHandle,
    @Inject(AuthService) auth: AuthService,
    @Inject(AI_GATEWAY) private readonly gateway: AiGateway,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(ParsersService) private readonly parsers: ParsersService,
    @Inject(TENANT_MODULE_REGISTRY) private readonly modules: TenantModuleRegistry,
    @Inject(LOADED_MODULES) private readonly loaded: LoadedModule[],
  ) {
    this.permissions = auth.registry;
  }

  async generate(ctx: TenantContext, body: unknown): Promise<ProposalView> {
    this.permissions.require(ctx, 'ai.generate');
    const parsed = generationRequestSchema.safeParse(body);
    if (!parsed.success)
      throw new ValidationError(
        'Invalid proposal request',
        parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      );
    const request = parsed.data;
    // A mapping reads the source's raw records, which only source managers may see.
    if (request.kind === 'mapping') this.permissions.require(ctx, 'sources.manage');
    if (SECRET_TOKEN.test(request.instruction) || request.instruction.includes(MASKED))
      throw new ValidationError('The instruction carries a secret value', [
        { path: 'instruction', message: 'remove the secret before asking the assistant' },
      ]);

    const prepared = await tenantScope(this.database.db, ctx, (tx) =>
      this.prepare(tx, ctx, request),
    );
    const allowed = PROPOSAL_KIND_OBJECTS[request.kind];
    const wire = proposalWireSchema(allowed);
    const sourceId = prepared.source?.id;
    const attempt: Attempt = { decoded: null, proposal: null, objects: [] };
    const output = z.unknown().superRefine((value, zctx) => {
      const result = decodeProposalWire(value, { allowedKinds: allowed, sourceId });
      attempt.decoded = result.decoded;
      attempt.proposal = result.proposal;
      attempt.objects = [];
      let issues = result.issues;
      if (result.proposal) {
        const tenant = validateAgainstTenant(result.proposal, prepared.state);
        attempt.objects = tenant.objects;
        issues = tenant.issues;
      }
      for (const issue of issues)
        zctx.addIssue({
          code: 'custom',
          path: issue.path
            .split('.')
            .filter((p) => p.length > 0)
            .map((p) => (/^\d+$/.test(p) ? Number(p) : p)),
          message: issue.message,
        });
    });

    const id = randomUUID();
    let status: AiGenerationStatus;
    let issues: ProposalIssue[] = [];
    let failure: DomainError | null = null;
    let rethrow: unknown = null;
    let meta: { provider: string | null; model: string | null; attempts: number } = {
      provider: this.gateway.provider,
      model: this.gateway.model,
      attempts: 0,
    };
    let mappingPreview: MappingPreview | undefined;
    let warnings: ProposalIssue[] = [];
    try {
      const result = await this.gateway.run(ctx, {
        purpose: prepared.purpose,
        instruction: prepared.instruction,
        context: prepared.context.text,
        output,
        outputJsonSchema: z.toJSONSchema(wire, { io: 'output' }) as Record<string, unknown>,
        outputName: PROPOSAL_SCHEMA_NAME,
        effort: 'high',
        runId: id,
      });
      meta = { provider: result.provider, model: result.model, attempts: result.attempts };
      status = 'proposed';
      const proposal = attempt.proposal as Proposal | null;
      if (proposal && prepared.source && prepared.target) {
        const preview = await this.previewMappings(ctx, proposal, prepared);
        mappingPreview = preview.preview;
        issues = preview.issues;
        warnings = preview.warnings;
        if (issues.length > 0) status = 'invalid';
      }
    } catch (e) {
      if (e instanceof AiOutputInvalid) {
        status = 'invalid';
        issues = e.problems.map((p) => ({ path: p.path, message: p.message }));
        meta = { ...meta, attempts: 2 };
      } else if (
        e instanceof AiLimitExceeded ||
        e instanceof AiRefusal ||
        e instanceof AiProviderError
      ) {
        status = 'failed';
        failure = e;
        rethrow = e;
      } else if (e instanceof Error && e.name === 'AiFixtureMissing') {
        // The fake provider has no recording for this request: a provider failure to the caller.
        status = 'failed';
        failure = new AiProviderError(e.message);
        rethrow = failure;
      } else {
        throw e;
      }
    }

    const validation: StoredValidation = {
      valid: status === 'proposed',
      issues: failure ? [{ path: '', message: failure.message }] : issues,
      warnings,
      objects: status === 'failed' ? [] : attempt.objects,
      ...(mappingPreview ? { mappingPreview } : {}),
      ...(failure ? { error: { code: failure.code, message: failure.message } } : {}),
    };
    const stored = status === 'failed' ? null : (attempt.proposal ?? attempt.decoded);
    const row = await tenantScope(this.database.db, ctx, async (tx) => {
      const usage = await new AiUsageRepository(tx, ctx.tenantId).byRunId(id);
      const inserted = await new AiGenerationRepository(tx, ctx.tenantId).insert({
        id,
        kind: request.kind,
        purpose: prepared.purpose,
        instruction: request.instruction,
        sourceId: prepared.source?.id ?? null,
        entityType: prepared.target?.key ?? null,
        contextSummary: prepared.context.summary,
        output: stored,
        validation,
        status,
        errorCode: failure?.code ?? null,
        provider: (usage?.provider ?? meta.provider) as AiGenerationRow['provider'],
        model: usage?.model ?? meta.model,
        attempts: usage?.attempts ?? meta.attempts,
        usageId: usage?.id ?? null,
        requestedBy: ctx.actorId,
        requesterType: ctx.actorType,
      });
      await new PgAuditWriter(tx).write(ctx, {
        action: 'ai.generate',
        targetType: 'ai_generation',
        targetId: id,
        after: {
          kind: request.kind,
          instruction: request.instruction,
          status,
          objects: validation.objects.map(({ kind, key, action }) => ({ kind, key, action })),
          issues: validation.issues.length,
          error: failure?.code ?? null,
          usageId: usage?.id ?? null,
        },
      });
      await new PgOutboxAppender(tx).append(
        createEvent(ctx, 'ai.proposal_created', { generationId: id, kind: request.kind, status }),
      );
      return inserted;
    });
    if (rethrow) throw rethrow;
    return toView(row);
  }

  async list(ctx: TenantContext, query: unknown): Promise<ProposalSummary[]> {
    this.requireReader(ctx);
    const parsed = listQuerySchema.safeParse(query ?? {});
    if (!parsed.success)
      throw new ValidationError(
        'Invalid filter',
        parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      );
    const rows = await tenantScope(this.database.db, ctx, (tx) =>
      new AiGenerationRepository(tx, ctx.tenantId).list({
        ...(parsed.data.status ? { status: parsed.data.status } : {}),
        ...(parsed.data.kind ? { kind: parsed.data.kind } : {}),
      }),
    );
    return rows.map(toSummary);
  }

  async get(ctx: TenantContext, id: string): Promise<ProposalView> {
    this.requireReader(ctx);
    if (!z.uuid().safeParse(id).success) throw new NotFoundError('Proposal', id);
    const row = await tenantScope(this.database.db, ctx, (tx) =>
      new AiGenerationRepository(tx, ctx.tenantId).byId(id),
    );
    if (!row) throw new NotFoundError('Proposal', id);
    return toView(row);
  }

  /**
   * Validates a proposal in the stored form again, with the checks generation runs (R6.11, R6.12,
   * R6.15): the configuration schemas and allowed kinds (`checkProposal`), the tenant's current
   * configuration and, for a mapping, the parser preview on the source's samples. Used when the
   * approver edits a proposal and again just before it is approved. Writes nothing.
   */
  async revalidate(
    ctx: TenantContext,
    row: AiGenerationRow,
    value: unknown,
  ): Promise<{
    proposal: Proposal | null;
    stored: Proposal | DecodedProposal;
    validation: ProposalValidation;
  }> {
    const request: GenerationRequest = {
      kind: row.kind,
      instruction: row.instruction,
      ...(row.sourceId ? { sourceId: row.sourceId } : {}),
      ...(row.kind === 'mapping' && row.entityType ? { entityType: row.entityType } : {}),
    };
    const prepared = await tenantScope(this.database.db, ctx, (tx) =>
      this.prepare(tx, ctx, request),
    );
    const checked = checkProposal(value, {
      allowedKinds: PROPOSAL_KIND_OBJECTS[row.kind],
      sourceId: prepared.source?.id,
    });
    let issues = checked.issues;
    let warnings: ProposalIssue[] = [];
    let objects: ProposedObjectOutcome[] = [];
    let mappingPreview: MappingPreview | undefined;
    if (checked.proposal) {
      const tenant = validateAgainstTenant(checked.proposal, prepared.state);
      issues = tenant.issues;
      objects = tenant.objects;
      if (issues.length === 0 && prepared.source && prepared.target) {
        const preview = await this.previewMappings(ctx, checked.proposal, prepared);
        mappingPreview = preview.preview;
        issues = preview.issues;
        warnings = preview.warnings;
      }
    }
    return {
      proposal: issues.length === 0 ? checked.proposal : null,
      stored: checked.proposal ?? checked.decoded,
      validation: {
        valid: issues.length === 0,
        issues,
        warnings,
        objects,
        ...(mappingPreview ? { mappingPreview } : {}),
      },
    };
  }

  /** The queue is read by those who ask (`ai.generate`) and those who review (`ai.approve`). */
  private requireReader(ctx: TenantContext): void {
    if (this.permissions.has(ctx, 'ai.approve')) return;
    this.permissions.require(ctx, 'ai.generate');
  }

  private async prepare(
    tx: TenantTransaction,
    ctx: TenantContext,
    request: GenerationRequest,
  ): Promise<Prepared> {
    const entityTypes = await new EntityTypeRepository(tx, ctx.tenantId).list();
    const definitions = await new SemanticDefinitionRepository(tx, ctx.tenantId).list();
    const configObjects = new ConfigObjectRepository(tx, ctx.tenantId);
    const pages = await configObjects.list('page');
    const menus = await configObjects.list('menu');
    const contributions = await tenantContributions(tx, ctx.tenantId, this.modules);
    const currency = await readCurrencySettings(tx, ctx.tenantId);
    const pagePermissions = contributions.permissions(this.permissions.list()).map((p) => p.key);
    const state: TenantConfigState = {
      tenantId: ctx.tenantId,
      entityTypes,
      definitions,
      pages,
      contributions,
      pagePermissions: new Set(pagePermissions),
      currency,
      planOptions: {
        canRead: (_key, type) =>
          !type.readPermission ||
          (this.permissions.isRegistered(type.readPermission) &&
            this.permissions.has(ctx, type.readPermission)),
      },
      checkPage: (document) => this.config.checkDraft('page', document),
    };

    if (request.kind !== 'mapping') {
      const context = configContext({
        entityTypes,
        definitions,
        widgetTypes: widgetTypesFor(this.loaded, contributions),
        pages: pages
          .filter((p) => contributions.servesObjectOf(p.moduleKey))
          .map((p) => ({ key: p.key, title: p.name })),
        menus: menus.map((m) => m.key),
        pagePermissions,
      });
      return {
        purpose: 'generate_config',
        instruction: configInstruction(
          request.kind,
          PROPOSAL_KIND_OBJECTS[request.kind],
          request.instruction,
        ),
        context,
        state,
        source: null,
        target: null,
        sampleRunId: null,
      };
    }

    // Mapping suggestion (R6.18): the source, its target entity type and up to 20 sample records.
    const sourceId = request.sourceId ?? '';
    const source = await new DataSourceRepository(tx, ctx.tenantId).byId(sourceId);
    if (!source) throw new NotFoundError('Data source', sourceId);
    const ingestion = new IngestionRepository(tx, ctx.tenantId);
    const parser = await ingestion.activeParserFor(source.id);
    const target = await this.targetOf(entityTypes, source, parser?.entityTypeId ?? null, request);
    const run = (await ingestion.listRuns(source.id, 50)).find(
      (r) => r.trigger !== 'replay' && r.status !== 'skipped',
    );
    const raws = run ? await ingestion.rawRecordsOfRun(run.id) : [];
    const samples = sampleRecords(
      raws.map((r) => r.payload),
      target,
    );
    if (!run || samples.samples.length === 0)
      throw new ValidationError('The source has no sample records to map', [
        { path: 'sourceId', message: 'run the source once so it has raw records' },
      ]);
    state.mapping = {
      target,
      columns: new Set(samples.columns),
      hasParser: parser !== null,
    };
    return {
      purpose: 'suggest_mapping',
      instruction: mappingInstruction(target.key, source.name, request.instruction),
      context: mappingContext({
        source: { id: source.id, name: source.name, connector: source.connectorType },
        target,
        samples,
        runId: run.id,
      }),
      state,
      source,
      target,
      sampleRunId: run.id,
    };
  }

  /** The requested target, else the one the source's parser or upload configuration feeds. */
  private async targetOf(
    entityTypes: readonly EntityTypeRow[],
    source: DataSourceRow,
    parserTargetId: string | null,
    request: GenerationRequest,
  ): Promise<EntityTypeRow> {
    const active = entityTypes.filter((t) => t.status === 'active');
    if (request.entityType) {
      const type = active.find((t) => t.key === request.entityType);
      if (!type)
        throw new ValidationError('Unknown target entity type', [
          { path: 'entityType', message: `no entity type ${request.entityType}` },
        ]);
      return type;
    }
    const config = source.config as { entityTypeId?: unknown } | null;
    const id =
      parserTargetId ??
      (source.connectorType === 'upload' && typeof config?.entityTypeId === 'string'
        ? config.entityTypeId
        : null);
    const type = id ? active.find((t) => t.id === id) : undefined;
    if (!type)
      throw new ValidationError('The source has no target entity type', [
        { path: 'entityType', message: 'name the entity type the mapping should fill' },
      ]);
    return type;
  }

  /** The parser preview of each proposed mapping on the sample run (R6.18). */
  private async previewMappings(
    ctx: TenantContext,
    proposal: Proposal,
    prepared: Prepared,
  ): Promise<{
    preview: MappingPreview | undefined;
    issues: ProposalIssue[];
    warnings: ProposalIssue[];
  }> {
    const issues: ProposalIssue[] = [];
    const warnings: ProposalIssue[] = [];
    let preview: MappingPreview | undefined;
    for (const [i, object] of proposal.objects.entries()) {
      if (object.kind !== 'mapping' || !prepared.source) continue;
      try {
        preview = await this.parsers.previewMappingBySource(
          ctx,
          prepared.source.id,
          object.document,
          prepared.sampleRunId,
        );
      } catch (e) {
        if (!(e instanceof ValidationError)) throw e;
        const found = (e.details?.['issues'] ?? []) as ProposalIssue[];
        for (const issue of found.length > 0 ? found : [{ path: '', message: e.message }])
          issues.push({
            path: ['objects', i, 'document', issue.path].filter((p) => p !== '').join('.'),
            message: issue.message,
          });
        continue;
      }
      if (preview.missingColumns.length > 0)
        issues.push({
          path: `objects.${i}.document.columns`,
          message: `the samples have no column ${preview.missingColumns.join(', ')}`,
        });
      const { previewed, wouldReject } = preview.summary;
      if (wouldReject > 0) {
        const first = preview.rows.find((r) => r.errors.length > 0)?.errors[0];
        warnings.push({
          path: `objects.${i}.document`,
          message: `${wouldReject} of ${previewed} sample records would be rejected${first ? ` (first: ${first.field ?? 'record'}: ${first.message})` : ''}`,
        });
      }
    }
    return { preview, issues, warnings };
  }
}
