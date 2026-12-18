import type { TenantContributions } from '@tessera/core';
import type { ConfigObjectRow, EntityTypeRow, SemanticDefinitionRow } from '@tessera/db';
import type { ConfigObject, EntityType, Proposal, ProposalIssue } from '@tessera/schemas';
import {
  buildModel,
  compile,
  postgresJsonbDialect,
  SemanticModelError,
  SemanticQueryError,
  type CurrencyOptions,
  type PlanOptions,
  type SemanticModel,
} from '@tessera/semantic';
import { semanticQuerySchema } from '@tessera/schemas';
import { compilerQuery } from '../semantic/semantic.service';
import { modelDefinitionOf } from '../semantic/semantic-model';

/**
 * The tenant half of proposal validation (Spec 06, R6.11, R6.12): what a human save would refuse
 * because of the tenant's other configuration. Pure over the state the service read inside the
 * tenant scope, so the gateway can run it on every attempt and feed its issues back for the one
 * retry. Nothing is written.
 */

/** What a proposed object would do to the tenant's configuration on approval (T6.5). */
export interface ProposedObjectOutcome {
  index: number;
  kind: Proposal['objects'][number]['kind'];
  key: string;
  action: 'create' | 'update';
}

export interface TenantConfigState {
  tenantId: string;
  entityTypes: readonly EntityTypeRow[];
  definitions: readonly SemanticDefinitionRow[];
  /** The tenant's pages (with `moduleKey` for those a module seeded). */
  pages: readonly ConfigObjectRow[];
  contributions: TenantContributions;
  /** Permission keys a proposed page may name: registered and available to the tenant. */
  pagePermissions: ReadonlySet<string>;
  currency: CurrencyOptions;
  planOptions: PlanOptions;
  /** The configuration service's own dry-run check of a page (schema, permission, widgets). */
  checkPage: (
    document: unknown,
  ) =>
    | { ok: true; document: ConfigObject }
    | { ok: false; issues: ReadonlyArray<{ path: string; message: string }> };
  /** For a mapping: the target entity type, the columns of the samples and whether a parser exists. */
  mapping?: { target: EntityTypeRow; columns: ReadonlySet<string>; hasParser: boolean };
}

export interface TenantValidation {
  issues: ProposalIssue[];
  objects: ProposedObjectOutcome[];
}

const join = (...parts: Array<string | number>) =>
  parts
    .map(String)
    .filter((p) => p.length > 0)
    .join('.');

function modelError(e: unknown): string | null {
  if (e instanceof SemanticModelError) return e.message;
  if (e instanceof SemanticQueryError) return e.message;
  return null;
}

function keyOf(object: Proposal['objects'][number]): string {
  switch (object.kind) {
    case 'entity_type':
    case 'metric':
    case 'dimension':
    case 'page':
      return object.document.key;
    case 'mapping':
      return object.document.entityType;
  }
}

export function validateAgainstTenant(
  proposal: Proposal,
  state: TenantConfigState,
): TenantValidation {
  const issues: ProposalIssue[] = [];
  const at = (i: number, ...rest: Array<string | number>) =>
    join('objects', i, 'document', ...rest);
  const objects: ProposedObjectOutcome[] = [];

  // One object per kind and key.
  const seen = new Map<string, number>();
  proposal.objects.forEach((object, i) => {
    const id = `${object.kind}:${keyOf(object)}`;
    if (seen.has(id))
      issues.push({
        path: at(i, 'key'),
        message: `${object.kind} ${keyOf(object)} is proposed twice`,
      });
    seen.set(id, i);
  });

  // Entity types: references must resolve; the model must still build with the change.
  const existingTypes = new Map(state.entityTypes.map((t) => [t.key, t]));
  const proposedTypes = proposal.objects.flatMap((o, i) =>
    o.kind === 'entity_type' ? [{ index: i, document: o.document }] : [],
  );
  const knownTypeKeys = new Set([
    ...state.entityTypes.filter((t) => t.status === 'active').map((t) => t.key),
    ...proposedTypes.map((t) => t.document.key),
  ]);
  for (const { index, document } of proposedTypes) {
    document.fields.forEach((f, j) => {
      if (f.type === 'reference' && f.referenceTo && !knownTypeKeys.has(f.referenceTo))
        issues.push({
          path: at(index, 'fields', j, 'referenceTo'),
          message: `no entity type ${f.referenceTo}`,
        });
    });
  }
  const typeRows: EntityTypeRow[] = state.entityTypes.map((row) => {
    const proposed = proposedTypes.find((t) => t.document.key === row.key);
    return proposed ? { ...row, definition: proposed.document, status: 'active' } : row;
  });
  for (const { document } of proposedTypes) {
    if (!existingTypes.has(document.key)) typeRows.push(pseudoType(state.tenantId, document));
  }

  let definitions = [...state.definitions];
  let model: SemanticModel | null = tryBuild(typeRows, definitions);
  if (!model) {
    // The proposed entity types break the existing definitions: name the culprits.
    for (const { index, document } of proposedTypes) {
      const alone = state.entityTypes.map((row) =>
        row.key === document.key ? { ...row, definition: document } : row,
      );
      if (!existingTypes.has(document.key)) alone.push(pseudoType(state.tenantId, document));
      const message = buildError(alone, definitions);
      if (message)
        issues.push({
          path: at(index),
          message: `the change breaks existing definitions: ${message}`,
        });
    }
    model = tryBuild(state.entityTypes, definitions);
  }

  // Dimensions, then aggregate metrics, then formulas, each kept only if the model still builds.
  const order = (o: Proposal['objects'][number]): number =>
    o.kind === 'dimension' ? 0 : o.kind === 'metric' && !('formula' in o.document) ? 1 : 2;
  const proposedDefinitions = proposal.objects
    .map((object, index) => ({ object, index }))
    .filter(({ object }) => object.kind === 'metric' || object.kind === 'dimension')
    .sort((a, b) => order(a.object) - order(b.object) || a.index - b.index);
  for (const { object, index } of proposedDefinitions) {
    if (object.kind !== 'metric' && object.kind !== 'dimension') continue;
    const document = object.document as { key: string; entityType?: string };
    const current = definitions.find((d) => d.kind === object.kind && d.key === document.key);
    const candidate: SemanticDefinitionRow = {
      id: current?.id ?? `proposed-${object.kind}-${document.key}`,
      tenantId: state.tenantId,
      kind: object.kind,
      key: document.key,
      entityTypeId: document.entityType
        ? (typeRows.find((t) => t.key === document.entityType)?.id ?? null)
        : null,
      definition: object.document,
      version: current?.version ?? 1,
      createdAt: new Date(0),
      updatedAt: new Date(0),
    };
    const next = [...definitions.filter((d) => d !== current), candidate];
    const message = buildError(typeRows, next);
    if (message) {
      issues.push({ path: at(index), message });
      continue;
    }
    definitions = next;
    model = tryBuild(typeRows, definitions) ?? model;
  }

  // Pages: the configuration service's own check, then what only the tenant can answer.
  const pagesByKey = new Map(state.pages.map((p) => [p.key, p]));
  proposal.objects.forEach((object, i) => {
    if (object.kind !== 'page') return;
    const page = object.document;
    const existing = pagesByKey.get(page.key);
    if (existing?.moduleKey)
      issues.push({
        path: at(i, 'key'),
        message: `page ${page.key} belongs to module ${existing.moduleKey}; proposals never change a module's objects`,
      });
    const checked = state.checkPage(page);
    if (!checked.ok)
      for (const issue of checked.issues)
        issues.push({ path: at(i, issue.path), message: issue.message });
    if (!state.pagePermissions.has(page.permission))
      issues.push({
        path: at(i, 'permission'),
        message: `${page.permission} is not a permission this tenant has; use one listed in the context`,
      });
    page.widgets.forEach((widget, j) => {
      if (!state.contributions.allowsWidgetType(widget.type))
        issues.push({
          path: at(i, 'widgets', j, 'type'),
          message: `widget type ${widget.type} belongs to a module this tenant has not enabled`,
        });
      if (widget.query && model) {
        const message = compileError(widget.query, model, state);
        if (message) issues.push({ path: at(i, 'widgets', j, 'query'), message });
      }
    });
    page.filters.forEach((filter, j) => {
      if (!model) return;
      const message = compileError({ dimensions: [filter.dimension] }, model, state);
      if (message) issues.push({ path: at(i, 'filters', j, 'dimension'), message });
    });
  });

  // Mappings: the target and its fields, and columns the samples actually have.
  proposal.objects.forEach((object, i) => {
    if (object.kind !== 'mapping') return;
    const mapping = state.mapping;
    if (!mapping) {
      issues.push({ path: at(i), message: 'a mapping needs a source with sample records' });
      return;
    }
    const document = object.document;
    if (document.entityType !== mapping.target.key)
      issues.push({ path: at(i, 'entityType'), message: `must be ${mapping.target.key}` });
    const fields = new Set(mapping.target.definition.fields.map((f) => f.key));
    document.columns.forEach((c, j) => {
      if (!fields.has(c.target))
        issues.push({
          path: at(i, 'columns', j, 'target'),
          message: `${mapping.target.key} has no field ${c.target}`,
        });
      const sources = [
        ...(c.source !== null ? [c.source] : []),
        ...c.transforms.flatMap((t) => (t.op === 'concat' ? t.columns : [])),
      ];
      for (const column of sources) {
        if (!mapping.columns.has(column))
          issues.push({
            path: at(i, 'columns', j, 'source'),
            message: `the samples have no column ${column}`,
          });
      }
    });
  });

  proposal.objects.forEach((object, index) => {
    const key = keyOf(object);
    const exists =
      object.kind === 'entity_type'
        ? existingTypes.has(key)
        : object.kind === 'page'
          ? pagesByKey.has(key)
          : object.kind === 'mapping'
            ? (state.mapping?.hasParser ?? false)
            : state.definitions.some((d) => d.kind === object.kind && d.key === key);
    objects.push({ index, kind: object.kind, key, action: exists ? 'update' : 'create' });
  });

  return { issues, objects };
}

function pseudoType(tenantId: string, document: EntityType): EntityTypeRow {
  return {
    id: `proposed-entity-type-${document.key}`,
    tenantId,
    key: document.key,
    definition: document,
    version: 1,
    status: 'active',
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
}

function tryBuild(
  types: readonly EntityTypeRow[],
  definitions: readonly SemanticDefinitionRow[],
): SemanticModel | null {
  try {
    return buildModel(modelDefinitionOf(types, definitions));
  } catch (e) {
    if (modelError(e) !== null) return null;
    throw e;
  }
}

function buildError(
  types: readonly EntityTypeRow[],
  definitions: readonly SemanticDefinitionRow[],
): string | null {
  try {
    buildModel(modelDefinitionOf(types, definitions));
    return null;
  } catch (e) {
    const message = modelError(e);
    if (message !== null) return message;
    throw e;
  }
}

/** The semantic API's validation of a widget query: compiled against the candidate model, never run. */
function compileError(
  query: unknown,
  model: SemanticModel,
  state: TenantConfigState,
): string | null {
  const parsed = semanticQuerySchema.safeParse(query);
  if (!parsed.success) return parsed.error.issues[0]?.message ?? 'invalid query';
  try {
    compile(compilerQuery(parsed.data), model, postgresJsonbDialect, {
      ...state.planOptions,
      currency: state.currency,
    });
    return null;
  } catch (e) {
    const message = modelError(e);
    if (message !== null) return message;
    throw e;
  }
}
