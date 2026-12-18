'use client';

import { useId } from 'react';
import type { SemanticQuery } from '@tessera/schemas';
import { checkQuery, type Cardinality, type QuerySpec } from '@tessera/widgets/schemas';
import {
  BUILDER_FILTER_OPS,
  buildQuery,
  defaultTimeRange,
  selectionOf,
  valueKindOf,
  type BuilderFilterOp,
  type DocumentIssue,
  type FilterSelection,
  type QuerySelection,
} from '@/lib/admin/builder-document';
import {
  compatibleMetrics,
  compatibleWith,
  type CatalogDimension,
  type CatalogReach,
  type CatalogTimeGrain,
  type SemanticCatalog,
} from '@/lib/admin/semantic-catalog';
import styles from './builder.module.css';
import { REFUSED, useBuffered } from './use-buffered';
import type { PreviewState } from './widget-preview';

export interface QueryBuilderProps {
  catalog: SemanticCatalog;
  spec: QuerySpec;
  query: SemanticQuery | undefined;
  /** Commits a new query (null removes it); one undo step per call. */
  onCommit: (query: SemanticQuery | null) => void;
  /** What the live preview's query last returned: the API's refusal message and warnings. */
  preview: PreviewState | null | undefined;
}

const GRAIN_LABELS: Record<CatalogTimeGrain, string> = {
  day: 'Day',
  week: 'Week',
  month: 'Month',
  quarter: 'Quarter',
  year: 'Year',
};

function opLabel(op: BuilderFilterOp, dimension: CatalogDimension | undefined): string {
  const dated = dimension ? valueKindOf(dimension.type) === 'date' : false;
  switch (op) {
    case 'eq':
      return 'equals';
    case 'in':
      return 'is one of';
    case 'between':
      return dated ? 'date range' : 'between';
  }
}

function dimensionLabel(catalog: SemanticCatalog, reach: CatalogReach | string): string {
  const key = typeof reach === 'string' ? reach : reach.key;
  const found = catalog.dimensions.find((d) => d.key === key);
  const label = found ? `${found.label} (${found.entityTypeName})` : key;
  return typeof reach !== 'string' && reach.via ? `${label}, through ${reach.via.label}` : label;
}

function metricLabel(catalog: SemanticCatalog, key: string): string {
  return catalog.metrics.find((m) => m.key === key)?.name ?? key;
}

function filterOps(dimension: CatalogDimension | undefined): BuilderFilterOp[] {
  if (!dimension) return [];
  return BUILDER_FILTER_OPS.filter((op) => dimension.filterOperators.includes(op));
}

/** Adds the selected keys the catalog no longer offers, so they can still be seen and cleared. */
function withSelected(
  offered: readonly CatalogReach[],
  selected: readonly string[],
): CatalogReach[] {
  const keys = new Set(offered.map((r) => r.key));
  return [...offered, ...selected.filter((k) => !keys.has(k)).map((key) => ({ key }))];
}

function issueText(issues: readonly DocumentIssue[], path: string): string | undefined {
  return issues.find((i) => i.path === path || i.path.startsWith(`${path}.`))?.message;
}

function FieldError({ id, message }: { id: string; message: string | undefined }) {
  return message ? (
    <span id={id} className={styles.fieldError} role="alert">
      {message}
    </span>
  ) : null;
}

/**
 * The query builder of the inspector (R4.6): only what the tenant's catalog offers and what the
 * widget type takes. Metrics and dimensions narrow to the ones that combine with the selection
 * (relation dimensions say which reference they go through); the time range offers the
 * compatible time dimensions and the catalog's grains; filters offer the operators the catalog
 * allows per dimension; sort offers the selected columns; the limit is bounded by the catalog.
 * Every change is built into a `semanticQuerySchema` document by `buildQuery`; until it is
 * complete the issues show beside the controls and nothing is committed. The API's refusal of a
 * committed query, from the live preview, shows at the bottom.
 */
export function QueryBuilder({ catalog, spec, query, onCommit, preview }: QueryBuilderProps) {
  const id = useId();
  const options = { timeColumnKey: catalog.timeColumnKey, maxLimit: catalog.limit.max };
  const buffered = useBuffered<SemanticQuery | undefined, QuerySelection>(
    query,
    selectionOf,
    (next) => {
      const built = buildQuery(next, options);
      if (!built.ok) return REFUSED;
      onCommit(built.query);
      return built.query ?? undefined;
    },
  );
  const selection = buffered.value;
  const built = buildQuery(selection, options);
  const issues = built.ok ? [] : built.issues;
  const specIssues = built.ok && built.query ? checkQuery(spec, built.query) : [];

  if (spec.query === 'none') {
    return <p className={styles.hint}>This widget takes no query.</p>;
  }

  const update = (patch: Partial<QuerySelection>, immediate = true) =>
    buffered.set({ ...selection, ...patch }, { immediate });

  const compatible = compatibleWith(catalog, selection);
  const metrics = withSelected(
    compatibleMetrics(catalog, selection).map((m) => ({ key: m.key })),
    selection.metrics,
  );
  const dimensions = withSelected(compatible.dimensions, selection.dimensions);
  const timeDimensions = compatible.timeDimensions;
  const filterable = compatible.dimensions.filter(
    (r) => filterOps(catalog.dimensions.find((d) => d.key === r.key)).length > 0,
  );

  const pick = (
    cardinality: Cardinality,
    selected: readonly string[],
    key: string,
    on: boolean,
  ): string[] => {
    if (cardinality === 'one') return on ? [key] : [];
    return on ? [...selected.filter((k) => k !== key), key] : selected.filter((k) => k !== key);
  };

  const setFilter = (index: number, patch: Partial<FilterSelection>, immediate = true) =>
    update(
      { filters: selection.filters.map((f, i) => (i === index ? { ...f, ...patch } : f)) },
      immediate,
    );

  const newFilter = (ref: string): FilterSelection => {
    const dimension = catalog.dimensions.find((d) => d.key === ref);
    const op = filterOps(dimension)[0] ?? 'eq';
    return {
      ref,
      op,
      kind: dimension ? valueKindOf(dimension.type) : 'text',
      values: op === 'between' ? ['', ''] : [''],
    };
  };

  const sortable = [
    ...selection.metrics.map((key) => ({ key, label: metricLabel(catalog, key) })),
    ...selection.dimensions.map((key) => ({ key, label: dimensionLabel(catalog, key) })),
    ...(selection.time?.grain ? [{ key: catalog.timeColumnKey, label: 'Time period' }] : []),
  ];

  return (
    <div className={styles.queryBuilder} data-testid="builder-query" onBlur={buffered.flush}>
      {spec.metrics !== 'none' ? (
        spec.metrics === 'one' ? (
          <label className={styles.field}>
            Metric
            <select
              value={selection.metrics[0] ?? ''}
              onChange={(e) => update({ metrics: e.target.value ? [e.target.value] : [] })}
              data-testid="builder-query-metric"
            >
              <option value="">Choose a metric</option>
              {metrics.map((m) => (
                <option key={m.key} value={m.key}>
                  {metricLabel(catalog, m.key)}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <fieldset className={styles.fieldset} data-testid="builder-query-metrics">
            <legend>Metrics</legend>
            {metrics.length === 0 ? <p className={styles.hint}>No metric fits.</p> : null}
            {metrics.map((m) => (
              <label key={m.key} className={styles.checkbox}>
                <input
                  type="checkbox"
                  checked={selection.metrics.includes(m.key)}
                  onChange={(e) =>
                    update({
                      metrics: pick(spec.metrics, selection.metrics, m.key, e.target.checked),
                    })
                  }
                  data-testid={`builder-query-metric-${m.key}`}
                />
                {metricLabel(catalog, m.key)}
              </label>
            ))}
          </fieldset>
        )
      ) : null}

      {spec.dimensions !== 'none' ? (
        spec.dimensions === 'one' ? (
          <label className={styles.field}>
            Group by
            <select
              value={selection.dimensions[0] ?? ''}
              onChange={(e) => update({ dimensions: e.target.value ? [e.target.value] : [] })}
              data-testid="builder-query-dimension"
            >
              <option value="">Choose a dimension</option>
              {dimensions.map((d) => (
                <option key={d.key} value={d.key}>
                  {dimensionLabel(catalog, d)}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <fieldset className={styles.fieldset} data-testid="builder-query-dimensions">
            <legend>Group by</legend>
            {dimensions.length === 0 ? <p className={styles.hint}>No dimension fits.</p> : null}
            {dimensions.map((d) => (
              <label key={d.key} className={styles.checkbox}>
                <input
                  type="checkbox"
                  checked={selection.dimensions.includes(d.key)}
                  onChange={(e) =>
                    update({
                      dimensions: pick(
                        spec.dimensions,
                        selection.dimensions,
                        d.key,
                        e.target.checked,
                      ),
                    })
                  }
                  data-testid={`builder-query-dimension-${d.key}`}
                />
                {dimensionLabel(catalog, d)}
              </label>
            ))}
          </fieldset>
        )
      ) : null}

      {spec.time !== 'none' ? (
        <fieldset className={styles.fieldset} data-testid="builder-query-time">
          <legend>Time</legend>
          <label className={styles.checkbox}>
            <input
              type="checkbox"
              checked={selection.time !== null}
              disabled={spec.time === 'required' && selection.time !== null}
              onChange={(e) =>
                update({
                  time: e.target.checked
                    ? {
                        field: compatible.defaultTime ? null : (timeDimensions[0]?.key ?? null),
                        grain: spec.time === 'required' ? 'month' : null,
                        ...defaultTimeRange(),
                      }
                    : null,
                })
              }
              data-testid="builder-query-time-on"
            />
            {spec.time === 'required' ? 'Time range (this widget needs one)' : 'Use a time range'}
          </label>
          {selection.time ? (
            <>
              <label className={styles.field}>
                Time dimension
                <select
                  value={selection.time.field ?? ''}
                  onChange={(e) =>
                    selection.time &&
                    update({ time: { ...selection.time, field: e.target.value || null } })
                  }
                  data-testid="builder-query-time-field"
                >
                  {compatible.defaultTime || selection.time.field === null ? (
                    <option value="">Default time field</option>
                  ) : null}
                  {withSelected(
                    timeDimensions,
                    selection.time.field ? [selection.time.field] : [],
                  ).map((d) => (
                    <option key={d.key} value={d.key}>
                      {dimensionLabel(catalog, d)}
                    </option>
                  ))}
                </select>
              </label>
              <label className={styles.field}>
                Grain
                <select
                  value={selection.time.grain ?? ''}
                  onChange={(e) =>
                    selection.time &&
                    update({
                      time: {
                        ...selection.time,
                        grain: (e.target.value || null) as CatalogTimeGrain | null,
                      },
                    })
                  }
                  data-testid="builder-query-time-grain"
                >
                  {spec.time !== 'required' || selection.time.grain === null ? (
                    <option value="">No grain (one total)</option>
                  ) : null}
                  {catalog.timeGrains.map((g) => (
                    <option key={g} value={g}>
                      {GRAIN_LABELS[g]}
                    </option>
                  ))}
                </select>
              </label>
              <label className={styles.field}>
                From
                <input
                  type="date"
                  value={selection.time.from}
                  onChange={(e) =>
                    selection.time &&
                    update({ time: { ...selection.time, from: e.target.value } }, false)
                  }
                  aria-invalid={issueText(issues, 'time.from') ? true : undefined}
                  aria-describedby={`${id}-time-from`}
                  data-testid="builder-query-time-from"
                />
                <FieldError id={`${id}-time-from`} message={issueText(issues, 'time.from')} />
              </label>
              <label className={styles.field}>
                To (not included)
                <input
                  type="date"
                  value={selection.time.to}
                  onChange={(e) =>
                    selection.time &&
                    update({ time: { ...selection.time, to: e.target.value } }, false)
                  }
                  aria-invalid={issueText(issues, 'time.to') ? true : undefined}
                  aria-describedby={`${id}-time-to`}
                  data-testid="builder-query-time-to"
                />
                <FieldError id={`${id}-time-to`} message={issueText(issues, 'time.to')} />
              </label>
            </>
          ) : null}
        </fieldset>
      ) : null}

      <fieldset className={styles.fieldset} data-testid="builder-query-filters">
        <legend>Filters</legend>
        {selection.filters.map((filter, i) => {
          const dimension = catalog.dimensions.find((d) => d.key === filter.ref);
          const ops = filterOps(dimension);
          const inputType =
            filter.kind === 'date' ? 'date' : filter.kind === 'number' ? 'number' : 'text';
          const prefix = `builder-query-filter-${i}`;
          const error = issueText(issues, `filters.${i}`);
          return (
            <div key={i} className={styles.row} data-testid={prefix}>
              <label className={styles.field}>
                Dimension
                <select
                  value={filter.ref}
                  onChange={(e) =>
                    update({
                      filters: selection.filters.map((f, n) =>
                        n === i ? newFilter(e.target.value) : f,
                      ),
                    })
                  }
                  data-testid={`${prefix}-ref`}
                >
                  {withSelected(filterable, filter.ref ? [filter.ref] : []).map((d) => (
                    <option key={d.key} value={d.key}>
                      {dimensionLabel(catalog, d)}
                    </option>
                  ))}
                </select>
              </label>
              <label className={styles.field}>
                Operator
                <select
                  value={filter.op}
                  onChange={(e) => {
                    const op = e.target.value as BuilderFilterOp;
                    setFilter(i, {
                      op,
                      values:
                        op === 'between' ? [filter.values[0] ?? '', ''] : [filter.values[0] ?? ''],
                    });
                  }}
                  data-testid={`${prefix}-op`}
                >
                  {ops.map((op) => (
                    <option key={op} value={op}>
                      {opLabel(op, dimension)}
                    </option>
                  ))}
                </select>
              </label>
              {filter.kind === 'boolean' && filter.op === 'eq' ? (
                <label className={styles.field}>
                  Value
                  <select
                    value={filter.values[0] ?? ''}
                    onChange={(e) => setFilter(i, { values: [e.target.value] })}
                    data-testid={`${prefix}-value`}
                  >
                    <option value="">Choose</option>
                    <option value="true">Yes</option>
                    <option value="false">No</option>
                  </select>
                </label>
              ) : filter.op === 'between' ? (
                <>
                  <label className={styles.field}>
                    {filter.kind === 'date' ? 'From' : 'Low'}
                    <input
                      type={inputType}
                      value={filter.values[0] ?? ''}
                      onChange={(e) =>
                        setFilter(i, { values: [e.target.value, filter.values[1] ?? ''] }, false)
                      }
                      data-testid={`${prefix}-value-0`}
                    />
                  </label>
                  <label className={styles.field}>
                    {filter.kind === 'date' ? 'To' : 'High'}
                    <input
                      type={inputType}
                      value={filter.values[1] ?? ''}
                      onChange={(e) =>
                        setFilter(i, { values: [filter.values[0] ?? '', e.target.value] }, false)
                      }
                      data-testid={`${prefix}-value-1`}
                    />
                  </label>
                </>
              ) : (
                <label className={styles.field}>
                  {filter.op === 'in' ? 'Values, separated by commas' : 'Value'}
                  <input
                    type={filter.op === 'in' ? 'text' : inputType}
                    value={filter.op === 'in' ? filter.values.join(',') : (filter.values[0] ?? '')}
                    onChange={(e) =>
                      setFilter(
                        i,
                        {
                          values: filter.op === 'in' ? e.target.value.split(',') : [e.target.value],
                        },
                        false,
                      )
                    }
                    aria-invalid={error ? true : undefined}
                    data-testid={`${prefix}-value`}
                  />
                </label>
              )}
              <FieldError id={`${id}-filter-${i}`} message={error} />
              <button
                type="button"
                className={styles.linkButton}
                onClick={() => update({ filters: selection.filters.filter((_, n) => n !== i) })}
                data-testid={`${prefix}-remove`}
              >
                Remove filter
              </button>
            </div>
          );
        })}
        {selection.preserved.length > 0 ? (
          <p className={styles.hint}>
            {selection.preserved.length} more filter(s) from the JSON view are kept as they are.
          </p>
        ) : null}
        <button
          type="button"
          className={styles.toolButton}
          disabled={filterable.length === 0}
          onClick={() => {
            const first = filterable[0];
            if (first) update({ filters: [...selection.filters, newFilter(first.key)] });
          }}
          data-testid="builder-query-filter-add"
        >
          Add filter
        </button>
      </fieldset>

      <fieldset className={styles.fieldset} data-testid="builder-query-sort">
        <legend>Sort and limit</legend>
        {selection.sort.map((s, i) => (
          <div key={i} className={styles.row}>
            <label className={styles.field}>
              Sort by
              <select
                value={s.ref}
                onChange={(e) =>
                  update({
                    sort: selection.sort.map((x, n) =>
                      n === i ? { ...x, ref: e.target.value } : x,
                    ),
                  })
                }
                aria-invalid={issueText(issues, `sort.${i}`) ? true : undefined}
                data-testid={`builder-query-sort-${i}-ref`}
              >
                {sortable.some((o) => o.key === s.ref) ? null : (
                  <option value={s.ref}>{s.ref}</option>
                )}
                {sortable.map((o) => (
                  <option key={o.key} value={o.key}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            <label className={styles.field}>
              Direction
              <select
                value={s.dir}
                onChange={(e) =>
                  update({
                    sort: selection.sort.map((x, n) =>
                      n === i ? { ...x, dir: e.target.value === 'asc' ? 'asc' : 'desc' } : x,
                    ),
                  })
                }
                data-testid={`builder-query-sort-${i}-dir`}
              >
                <option value="desc">Highest first</option>
                <option value="asc">Lowest first</option>
              </select>
            </label>
            <FieldError id={`${id}-sort-${i}`} message={issueText(issues, `sort.${i}`)} />
            <button
              type="button"
              className={styles.linkButton}
              onClick={() => update({ sort: selection.sort.filter((_, n) => n !== i) })}
              data-testid={`builder-query-sort-${i}-remove`}
            >
              Remove sort
            </button>
          </div>
        ))}
        <button
          type="button"
          className={styles.toolButton}
          disabled={sortable.length === 0}
          onClick={() => {
            const first = sortable.find((o) => !selection.sort.some((s) => s.ref === o.key));
            if (first) update({ sort: [...selection.sort, { ref: first.key, dir: 'desc' }] });
          }}
          data-testid="builder-query-sort-add"
        >
          Add sort
        </button>
        <label className={styles.field}>
          Limit (rows)
          <input
            type="number"
            min={1}
            max={catalog.limit.max}
            step={1}
            value={selection.limit ?? ''}
            placeholder={`Default ${catalog.limit.default}`}
            onChange={(e) =>
              update({ limit: e.target.value === '' ? null : Number(e.target.value) }, false)
            }
            aria-invalid={issueText(issues, 'limit') ? true : undefined}
            aria-describedby={`${id}-limit`}
            data-testid="builder-query-limit"
          />
          <FieldError id={`${id}-limit`} message={issueText(issues, 'limit')} />
        </label>
      </fieldset>

      {issueText(issues, 'metrics') ? (
        <p className={styles.fieldError} role="alert" data-testid="builder-query-incomplete">
          {issueText(issues, 'metrics')}
        </p>
      ) : null}
      {specIssues.length > 0 ? (
        <ul className={styles.notes} data-testid="builder-query-spec">
          {specIssues.map((issue) => (
            <li key={issue.path}>This widget: {issue.message}.</li>
          ))}
        </ul>
      ) : null}
      {preview?.error ? (
        <p className={styles.fieldError} role="alert" data-testid="builder-query-error">
          The query was refused: {preview.error}
        </p>
      ) : null}
      {preview && preview.warnings.length > 0 ? (
        <ul className={styles.notes} role="note" data-testid="builder-query-warnings">
          {preview.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
