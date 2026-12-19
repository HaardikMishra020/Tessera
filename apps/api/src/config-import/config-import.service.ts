import { Inject, Injectable } from '@nestjs/common';
import {
  DomainError,
  ForbiddenError,
  ValidationError,
  type PermissionRegistry,
  type TenantContext,
} from '@tessera/core';
import {
  ConfigObjectRepository,
  EntityTypeRepository,
  PgAuditWriter,
  SemanticDefinitionRepository,
  tenantScope,
  type ConfigObjectKind,
  type DatabaseHandle,
  type TenantTransaction,
} from '@tessera/db';
import {
  configImportSchema,
  dimensionSchema,
  entityTypeSchema,
  IMPORT_MEMBERS,
  importModeSchema,
  metricSchema,
  type ImportItemResult,
  type ImportMember,
  type ImportMode,
  type ImportProblem,
  type ImportReport,
} from '@tessera/schemas';
import { parseFormula, type FormulaNode } from '@tessera/semantic';
import type { z } from 'zod';
import { AuthService } from '../auth/auth.service';
import { ConfigService } from '../config/config.service';
import { DATABASE } from '../database/database.module';
import { EntityTypesService } from '../entity-types/entity-types.service';
import { SemanticService } from '../semantic/semantic.service';
import { orderByReferences } from './import-order';

type Issue = { path: string; message: string };
type ConfigMember = 'pages' | 'menus' | 'filterSets' | 'fxRates';

/** The permission a single save of each member's kind needs (R9.24). */
const MEMBER_PERMISSION: Readonly<Record<ImportMember, string>> = {
  entityTypes: 'entity_types.manage',
  dimensions: 'semantic.manage',
  metrics: 'semantic.manage',
  pages: 'pages.edit',
  menus: 'pages.edit',
  filterSets: 'pages.edit',
  fxRates: 'pages.edit',
};

const CONFIG_KIND: Readonly<Record<ConfigMember, ConfigObjectKind>> = {
  pages: 'page',
  menus: 'menu',
  filterSets: 'filter_set',
  fxRates: 'fx_rates',
};

/**
 * The write order of R9.21: entity types, dimensions, aggregate metrics, formula metrics, filter
 * sets, FX rate tables, pages, menus. Within a stage, documents keep their bundle order, except that
 * entity types and formula metrics come after the ones of their stage they refer to.
 */
const STAGE = {
  entityType: 0,
  dimension: 1,
  aggregate: 2,
  formula: 3,
  filterSets: 4,
  fxRates: 5,
  pages: 6,
  menus: 7,
} as const;

/** One document that passed its kind's checks, ready to be written. */
interface Checked {
  member: ImportMember;
  /** 1-based position in its member array. */
  item: number;
  key: string;
  /** The document as the caller sent it: the service parses it exactly as a single save does. */
  body: unknown;
  stage: number;
  /** Keys of the same stage this document needs written first. */
  references: string[];
}

type CheckResult =
  | { ok: true; key: string; stage: number; references: string[] }
  | { ok: false; key: string | null; issues: Issue[] };

/** Thrown inside the transaction of a dry run so that everything it wrote is rolled back (R9.19). */
class DryRunRollback extends Error {
  constructor(readonly results: ImportItemResult[]) {
    super('dry run');
  }
}

function issuesOf(error: z.ZodError): Issue[] {
  return error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
}

function keyOf(body: unknown): string | null {
  return body !== null && typeof body === 'object' && 'key' in body && typeof body.key === 'string'
    ? body.key
    : null;
}

/** Metric keys a formula refers to, in order of first appearance. */
function formulaKeys(node: FormulaNode, into: string[] = []): string[] {
  switch (node.kind) {
    case 'ref':
      if (!into.includes(node.key)) into.push(node.key);
      break;
    case 'neg':
      formulaKeys(node.operand, into);
      break;
    case 'binary':
      formulaKeys(node.left, into);
      formulaKeys(node.right, into);
      break;
    case 'number':
      break;
  }
  return into;
}

/** `dimensions[2].field`: where a problem is, for the console's issue list. */
function issuePath(problem: Pick<ImportProblem, 'member' | 'item' | 'path'>): string {
  const at = `${problem.member}[${problem.item}]`;
  return problem.path === '' ? at : `${at}.${problem.path}`;
}

/** The 422 of R9.20: every problem, also as `details.issues` for the console's error display. */
function refused(message: string, problems: ImportProblem[], issues?: Issue[]): DomainError {
  return new DomainError('validation', message, 422, {
    issues: issues ?? problems.map((p) => ({ path: issuePath(p), message: p.message })),
    problems,
  });
}

/**
 * The configuration import (Spec 09, R9.17 to R9.25). A bundle of entity types, dimensions,
 * metrics, pages, menus, filter sets and FX rate tables is checked whole before anything is
 * written: the bundle shape, every document against its kind's checks, keys unique within a member,
 * the caller's permission for every member present, and in `create` mode every key for an object
 * that already exists. Then every document is written in dependency order in one transaction,
 * through the same service method a single save uses, so each gets that save's permission check,
 * model checks, audit row and event. Configuration objects are saved as drafts only. If any write
 * fails, nothing is kept and the answer names the document. A dry run does the same writes and
 * rolls them back.
 */
@Injectable()
export class ConfigImportService {
  private readonly permissions: PermissionRegistry;

  constructor(
    @Inject(DATABASE) private readonly database: DatabaseHandle,
    @Inject(AuthService) auth: AuthService,
    @Inject(EntityTypesService) private readonly entityTypes: EntityTypesService,
    @Inject(SemanticService) private readonly semantic: SemanticService,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {
    this.permissions = auth.registry;
  }

  async import(
    ctx: TenantContext,
    body: unknown,
    options: { mode: ImportMode; dryRun: boolean },
  ): Promise<ImportReport> {
    // AI output reaches configuration only through the approval queue (ADR 0006).
    if (ctx.actorType === 'ai')
      throw new ForbiddenError('Configuration is imported by a person', {
        tenantId: ctx.tenantId,
      });
    const { mode, dryRun } = options;
    const parsed = configImportSchema.safeParse(body);
    if (!parsed.success) throw refused('Invalid import bundle', [], issuesOf(parsed.error));
    const bundle = parsed.data;
    const present = IMPORT_MEMBERS.filter((m) => (bundle[m]?.length ?? 0) > 0);

    // R9.24: refused as a whole, before any document is looked at.
    for (const permission of new Set(present.map((m) => MEMBER_PERMISSION[m])))
      this.permissions.require(ctx, permission);

    const problems: ImportProblem[] = [];
    const checked: Checked[] = [];
    for (const member of present) {
      const seen = new Map<string, number>();
      for (const [index, document] of (bundle[member] ?? []).entries()) {
        const item = index + 1;
        const result = this.check(member, document);
        if (!result.ok) {
          for (const issue of result.issues)
            problems.push({ member, item, key: result.key, ...issue });
          continue;
        }
        const first = seen.get(result.key);
        if (first !== undefined) {
          problems.push({
            member,
            item,
            key: result.key,
            path: 'key',
            message: `the key ${result.key} is also used by item ${first}`,
          });
          continue;
        }
        seen.set(result.key, item);
        checked.push({
          member,
          item,
          key: result.key,
          body: document,
          stage: result.stage,
          references: result.references,
        });
      }
    }

    if (mode === 'create') problems.push(...(await this.conflicts(ctx, checked)));
    const ordered = this.order(checked, problems);
    if (problems.length > 0)
      throw refused(
        `The import was refused: ${problems.length} problem${problems.length === 1 ? '' : 's'}`,
        problems,
      );

    return this.write(ctx, ordered, mode, dryRun, present);
  }

  /** One document against its kind's schema and, for configuration objects, a draft save's checks. */
  private check(member: ImportMember, body: unknown): CheckResult {
    switch (member) {
      case 'entityTypes': {
        const parsed = entityTypeSchema.safeParse(body);
        if (!parsed.success) return { ok: false, key: keyOf(body), issues: issuesOf(parsed.error) };
        const references = parsed.data.fields.flatMap((f) =>
          f.type === 'reference' && f.referenceTo ? [f.referenceTo] : [],
        );
        return { ok: true, key: parsed.data.key, stage: STAGE.entityType, references };
      }
      case 'dimensions': {
        const parsed = dimensionSchema.safeParse(body);
        if (!parsed.success) return { ok: false, key: keyOf(body), issues: issuesOf(parsed.error) };
        return { ok: true, key: parsed.data.key, stage: STAGE.dimension, references: [] };
      }
      case 'metrics': {
        const parsed = metricSchema.safeParse(body);
        if (!parsed.success) return { ok: false, key: keyOf(body), issues: issuesOf(parsed.error) };
        if (!('formula' in parsed.data))
          return { ok: true, key: parsed.data.key, stage: STAGE.aggregate, references: [] };
        try {
          const references = formulaKeys(parseFormula(parsed.data.formula));
          return { ok: true, key: parsed.data.key, stage: STAGE.formula, references };
        } catch (e) {
          return {
            ok: false,
            key: parsed.data.key,
            issues: [{ path: 'formula', message: (e as Error).message }],
          };
        }
      }
      case 'pages':
      case 'menus':
      case 'filterSets':
      case 'fxRates': {
        const result = this.config.checkDraft(CONFIG_KIND[member], body);
        if (!result.ok) return { ok: false, key: keyOf(body), issues: result.issues };
        return { ok: true, key: result.document.key, stage: STAGE[member], references: [] };
      }
    }
  }

  /** R9.18: in `create` mode, a key the tenant already uses is a conflict. One read. */
  private async conflicts(ctx: TenantContext, checked: Checked[]): Promise<ImportProblem[]> {
    if (checked.length === 0) return [];
    const existing = await tenantScope(this.database.db, ctx, async (tx) => {
      const keys = new Set<string>();
      for (const row of await new EntityTypeRepository(tx, ctx.tenantId).list(true))
        keys.add(`entityTypes:${row.key}`);
      for (const row of await new SemanticDefinitionRepository(tx, ctx.tenantId).list())
        keys.add(`${row.kind === 'dimension' ? 'dimensions' : 'metrics'}:${row.key}`);
      const members = Object.entries(CONFIG_KIND) as [ConfigMember, ConfigObjectKind][];
      for (const row of await new ConfigObjectRepository(tx, ctx.tenantId).list()) {
        const member = members.find(([, kind]) => kind === row.kind)?.[0];
        if (member) keys.add(`${member}:${row.key}`);
      }
      return keys;
    });
    return checked
      .filter((doc) => existing.has(`${doc.member}:${doc.key}`))
      .map((doc) => ({
        member: doc.member,
        item: doc.item,
        key: doc.key,
        path: 'key',
        message: 'already exists',
      }));
  }

  /** The write order of R9.21; a reference cycle is a problem on every document on it. */
  private order(checked: Checked[], problems: ImportProblem[]): Checked[] {
    const stages = [...new Set(checked.map((d) => d.stage))].sort((a, b) => a - b);
    const ordered: Checked[] = [];
    for (const stage of stages) {
      const group = checked.filter((d) => d.stage === stage);
      const result = orderByReferences(group);
      if (result.ok) {
        ordered.push(...result.order.map((i) => group[i] as Checked));
        continue;
      }
      const cycle = result.cycle.map((i) => group[i] as Checked);
      const route = [...cycle, cycle[0] as Checked].map((d) => d.key).join(' → ');
      for (const doc of cycle)
        problems.push({
          member: doc.member,
          item: doc.item,
          key: doc.key,
          path: doc.member === 'metrics' ? 'formula' : 'fields',
          message: `refers to itself through a cycle: ${route}`,
        });
    }
    return ordered;
  }

  /** R9.21 to R9.23: every write in one transaction, rolled back on failure or for a dry run. */
  private async write(
    ctx: TenantContext,
    ordered: Checked[],
    mode: ImportMode,
    dryRun: boolean,
    present: ImportMember[],
  ): Promise<ImportReport> {
    // The document being written when the transaction failed; read after the rollback.
    const progress: { failing: Checked | null } = { failing: null };
    try {
      const results = await tenantScope(this.database.db, ctx, async (tx) => {
        const results: ImportItemResult[] = [];
        for (const doc of ordered) {
          progress.failing = doc;
          const action = await this.writeOne(tx, ctx, doc, mode);
          results.push({ member: doc.member, item: doc.item, key: doc.key, action });
        }
        progress.failing = null;
        if (dryRun) throw new DryRunRollback(results);
        const counts = Object.fromEntries(
          present.map((m) => [m, ordered.filter((d) => d.member === m).length]),
        );
        await new PgAuditWriter(tx).write(ctx, {
          action: 'config.import',
          targetType: 'config_import',
          after: {
            mode,
            counts,
            created: results.filter((r) => r.action === 'created').length,
            replaced: results.filter((r) => r.action === 'replaced').length,
          },
        });
        return results;
      });
      return { dryRun: false, mode, results };
    } catch (e) {
      if (e instanceof DryRunRollback) return { dryRun: true, mode, results: e.results };
      const doc = progress.failing;
      if (!(e instanceof DomainError) || !doc) throw e;
      // R9.22: the service's own status, message and issues, naming the document that failed.
      const found = (e.details?.['issues'] ?? []) as Issue[];
      const issues = found.length > 0 ? found : [{ path: '', message: e.message }];
      const problems: ImportProblem[] = issues.map((issue) => ({
        member: doc.member,
        item: doc.item,
        key: doc.key,
        path: issue.path,
        message: issue.message,
      }));
      throw new DomainError(
        e.code,
        `Import rolled back: ${doc.member} item ${doc.item} (${doc.key}): ${e.message}`,
        e.status,
        {
          ...e.details,
          failed: { member: doc.member, item: doc.item, key: doc.key },
          issues: problems.map((p) => ({ path: issuePath(p), message: p.message })),
          problems,
        },
      );
    }
  }

  /** One document through the service method a single save uses, inside the import's transaction. */
  private async writeOne(
    tx: TenantTransaction,
    ctx: TenantContext,
    doc: Checked,
    mode: ImportMode,
  ): Promise<ImportItemResult['action']> {
    switch (doc.member) {
      case 'entityTypes': {
        if (mode === 'replace') {
          // R9.18: an entity type is replaced at its current version.
          const current = await new EntityTypeRepository(tx, ctx.tenantId).byKey(doc.key);
          if (current) {
            await this.entityTypes.updateIn(tx, ctx, doc.key, doc.body, current.version);
            return 'replaced';
          }
        }
        await this.entityTypes.createIn(tx, ctx, doc.body);
        return 'created';
      }
      case 'dimensions':
      case 'metrics': {
        // Expecting version 0 makes a create fail if the definition appeared since the check.
        const view = await this.semantic.saveIn(
          tx,
          ctx,
          doc.member === 'dimensions' ? 'dimension' : 'metric',
          doc.key,
          doc.body,
          mode === 'create' ? 0 : null,
        );
        return view.version === 1 ? 'created' : 'replaced';
      }
      case 'pages':
      case 'menus':
      case 'filterSets':
      case 'fxRates': {
        // R9.25: a draft only; replacing writes a new draft version.
        const view = await this.config.saveDraftIn(
          tx,
          ctx,
          CONFIG_KIND[doc.member],
          doc.key,
          doc.body,
          mode === 'create' ? 0 : null,
          null,
        );
        return view.version === 1 ? 'created' : 'replaced';
      }
    }
  }
}

/** `?mode=`: `create` (the default) or `replace` (R9.18). */
export function modeOf(mode: string | undefined): ImportMode {
  if (mode === undefined) return 'create';
  const parsed = importModeSchema.safeParse(mode);
  if (!parsed.success)
    throw new ValidationError('Unknown import mode', [
      { path: 'mode', message: 'use create or replace' },
    ]);
  return parsed.data;
}

/** `?dryRun=`: `true` or `false` (the default) (R9.19). */
export function dryRunOf(dryRun: string | undefined): boolean {
  if (dryRun === undefined || dryRun === 'false') return false;
  if (dryRun === 'true') return true;
  throw new ValidationError('Invalid dryRun', [{ path: 'dryRun', message: 'use true or false' }]);
}
