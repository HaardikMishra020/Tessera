import type { SemanticModel } from './model';
import type { ColumnMeta, Dialect, QueryWarning } from './plan';
import { planQuery, type PlanOptions, type SemanticQuery } from './query';

export interface CompiledQuery {
  /** SQL text with numbered `$n` placeholders. */
  sql: string;
  params: unknown[];
  /** Output columns in result order, with the semantic type of each. */
  columns: ColumnMeta[];
  /**
   * Ids of every entity type the query reads: the root first, then each joined type once. A
   * result cache keys on these so a write to any of them invalidates the entry (R1.29).
   */
  entityTypeIds: string[];
  /**
   * When money is converted (R2.22): a second query, over the same scope, whose rows
   * (`{ currency, missing_from }`) {@link currencyWarnings} turns into the result's warnings (R2.23).
   */
  currencyCheck?: { sql: string; params: unknown[] };
}

/**
 * Validate and compile a semantic query (Spec 01, R1.26 and R1.27). Pure: the plan is built from
 * the model, the dialect turns it into text, and nothing here touches a store.
 */
export function compile(
  query: SemanticQuery,
  model: SemanticModel,
  dialect: Dialect,
  options: PlanOptions = {},
): CompiledQuery {
  const plan = planQuery(query, model, options);
  const { sql, params } = dialect.compile(plan);
  const entityTypeIds = [
    ...new Set([plan.root.entityType.id, ...plan.joins.map((j) => j.source.entityType.id)]),
  ];
  const compiled: CompiledQuery = { sql, params, columns: plan.columns, entityTypeIds };
  const check = dialect.compileCurrencyCheck?.(plan);
  if (check) compiled.currencyCheck = check;
  return compiled;
}

/** The warnings of a converted result (R2.23), from the rows of its {@link CompiledQuery.currencyCheck}. */
export function currencyWarnings(rows: readonly Record<string, unknown>[]): QueryWarning[] {
  return rows.map((row) => {
    const currency = String(row['currency']);
    const missingFrom = String(row['missing_from']);
    return {
      code: 'fx_rate_missing',
      currency,
      missingFrom,
      message: `No ${currency} rate on or before ${missingFrom}: those amounts are left out of the converted total.`,
    };
  });
}
