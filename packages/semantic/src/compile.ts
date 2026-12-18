import type { SemanticModel } from './model';
import type { ColumnMeta, Dialect } from './plan';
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
  return { sql, params, columns: plan.columns, entityTypeIds };
}
