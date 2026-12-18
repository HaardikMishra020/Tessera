/**
 * The semantic catalog as the page builder's query builder sees it (Spec 04, R4.6): the shape
 * `GET /semantic/catalog` returns, a browser fetch for it, and the pure narrowing that tells the
 * builder which dimensions and time dimensions still combine with what is already selected.
 *
 * The types mirror `SemanticCatalog` in `@tessera/semantic` (the web app does not depend on the
 * compiler package); the API builds the catalog from the same model the query endpoint validates
 * against, so everything offered here is a query the API accepts.
 */

export type CatalogFieldType =
  | 'timestamp'
  | 'date'
  | 'money'
  | 'quantity'
  | 'integer'
  | 'decimal'
  | 'text'
  | 'category'
  | 'boolean'
  | 'reference'
  | 'location'
  | 'attachment';

export type CatalogFilterOp =
  | 'eq'
  | 'neq'
  | 'in'
  | 'between'
  | 'contains'
  | 'is_null'
  | 'is_not_null'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte';

export type CatalogTimeGrain = 'day' | 'week' | 'month' | 'quarter' | 'year';

/** A dimension usable in a query, with the reference field it joins through when not on the root. */
export interface CatalogReach {
  key: string;
  via?: { field: string; label: string };
}

export interface CatalogCompatible {
  dimensions: CatalogReach[];
  timeDimensions: CatalogReach[];
  /** Whether `time` may omit `field` (the root has a default time field). */
  defaultTime: boolean;
}

export interface CatalogMetric {
  key: string;
  name: string;
  format?: { kind: 'number' | 'money' | 'percent'; currency?: string; decimals?: number };
  entityType: string;
  entityTypeName: string;
  compatible: CatalogCompatible;
}

export interface CatalogDimension {
  key: string;
  label: string;
  type: CatalogFieldType;
  entityType: string;
  entityTypeName: string;
  currency?: string;
  unit?: string;
  filterOperators: CatalogFilterOp[];
  /** Whether the dimension can be `time.field`. */
  time: boolean;
  /** What a query with no metrics, whose first dimension is this one, may add. */
  compatible: CatalogCompatible;
}

export interface SemanticCatalog {
  metrics: CatalogMetric[];
  dimensions: CatalogDimension[];
  timeGrains: CatalogTimeGrain[];
  /** Column key of the time bucket in results and `orderBy`. */
  timeColumnKey: string;
  limit: { default: number; max: number };
}

export const SEMANTIC_CATALOG_PATH = '/semantic/catalog';

export type CatalogOutcome =
  { ok: true; catalog: SemanticCatalog } | { ok: false; status: number; message: string };

/**
 * Fetch the acting tenant's catalog from the browser through the Next.js proxy, which forwards the
 * session cookie. A refusal or failure is an ordinary outcome for the builder to show.
 */
export async function fetchSemanticCatalog(
  init: { signal?: AbortSignal } = {},
  fetcher: typeof fetch = fetch,
): Promise<CatalogOutcome> {
  try {
    const res = await fetcher(`/api/v1${SEMANTIC_CATALOG_PATH}`, {
      ...(init.signal ? { signal: init.signal } : {}),
      headers: { accept: 'application/json' },
    });
    const body: unknown = await res.json().catch(() => null);
    if (res.ok) return { ok: true, catalog: body as SemanticCatalog };
    const message =
      typeof body === 'object' && body !== null && 'message' in body
        ? String((body as { message: unknown }).message)
        : `Loading the catalog failed with ${res.status}`;
    return { ok: false, status: res.status, message };
  } catch (e) {
    if (e instanceof Error && e.name === 'AbortError') throw e;
    return { ok: false, status: 0, message: 'The catalog could not be loaded' };
  }
}

function intersect(lists: readonly CatalogReach[][]): CatalogReach[] {
  const [first, ...rest] = lists;
  if (!first) return [];
  return first.filter((reach) => rest.every((list) => list.some((r) => r.key === reach.key)));
}

const NOTHING: CatalogCompatible = { dimensions: [], timeDimensions: [], defaultTime: false };

/**
 * What still combines with the current selection: with metrics, the dimensions every selected
 * metric reaches (nothing if they aggregate different entity types, which the API refuses);
 * without, what the first selected dimension reaches; with nothing selected, every dimension
 * (any one of them can start a query). Unknown keys are ignored.
 */
export function compatibleWith(
  catalog: SemanticCatalog,
  selection: { metrics: readonly string[]; dimensions: readonly string[] },
): CatalogCompatible {
  const metrics = selection.metrics
    .map((key) => catalog.metrics.find((m) => m.key === key))
    .filter((m): m is CatalogMetric => m !== undefined);
  if (metrics.length > 0) {
    if (metrics.some((m) => m.entityType !== metrics[0]?.entityType)) return NOTHING;
    return {
      dimensions: intersect(metrics.map((m) => m.compatible.dimensions)),
      timeDimensions: intersect(metrics.map((m) => m.compatible.timeDimensions)),
      defaultTime: metrics.every((m) => m.compatible.defaultTime),
    };
  }
  const first = selection.dimensions
    .map((key) => catalog.dimensions.find((d) => d.key === key))
    .find((d) => d !== undefined);
  if (first) return first.compatible;
  return {
    dimensions: catalog.dimensions.map((d) => ({ key: d.key })),
    timeDimensions: catalog.dimensions.filter((d) => d.time).map((d) => ({ key: d.key })),
    defaultTime: false,
  };
}

/**
 * Metrics that can join the selection: those aggregating the same entity type as the metrics
 * already chosen, or, with only dimensions chosen, those that reach every chosen dimension.
 */
export function compatibleMetrics(
  catalog: SemanticCatalog,
  selection: { metrics: readonly string[]; dimensions: readonly string[] },
): CatalogMetric[] {
  const chosen = catalog.metrics.find((m) => selection.metrics.includes(m.key));
  if (chosen) return catalog.metrics.filter((m) => m.entityType === chosen.entityType);
  return catalog.metrics.filter((m) =>
    selection.dimensions.every((key) => m.compatible.dimensions.some((d) => d.key === key)),
  );
}
