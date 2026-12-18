import type { PostgresConnectorConfig, PostgresSourceMode } from './config';

/** Column added to every incremental page: the cursor in the database's text form. */
export const CURSOR_ALIAS = '__tessera_cursor';

/** Alias of the source relation or subquery in every generated statement. */
const SOURCE_ALIAS = 'src';

export interface SqlStatement {
  text: string;
  params: readonly (string | number)[];
}

/** Double-quote an identifier. The schema already restricts identifiers; quoting keeps case. */
export function quoteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function column(name: string): string {
  return `${SOURCE_ALIAS}.${quoteIdentifier(name)}`;
}

/** The relation (table mode) or the configured SELECT as a subquery (query mode). */
export function sourceExpression(mode: PostgresSourceMode): string {
  if (mode.kind === 'table')
    return `${quoteIdentifier(mode.schema)}.${quoteIdentifier(mode.table)}`;
  return `(${mode.sql})`;
}

function fromClause(mode: PostgresSourceMode): string {
  return `FROM ${sourceExpression(mode)} AS ${SOURCE_ALIAS}`;
}

/** Zero rows, full column list: used by `test` and `describeSchema`. */
export function probeStatement(mode: PostgresSourceMode): SqlStatement {
  return { text: `SELECT ${SOURCE_ALIAS}.* ${fromClause(mode)} LIMIT 0`, params: [] };
}

/**
 * Full refresh: offset paging in a stable order. The id column gives a deterministic order when
 * configured; otherwise the first column does, which is enough for a one-shot read inside a
 * repeatable-read transaction.
 */
export function fullRefreshStatement(
  config: PostgresConnectorConfig,
  offset: number,
): SqlStatement {
  const order = config.idColumn ? column(config.idColumn) : '1';
  return {
    text: `SELECT ${SOURCE_ALIAS}.* ${fromClause(config.mode)} ORDER BY ${order} LIMIT $1 OFFSET $2`,
    params: [config.pageSize, offset],
  };
}

export interface IncrementalPosition {
  /** The stored checkpoint's cursor text; rows at or below it are skipped. */
  lowerBound: string | null;
  /** Keyset position within this run; both set once a page has been read. */
  lastCursor: string | null;
  lastId: string | null;
  /** Offset within this run, used only when no id column exists to break ties. */
  offset: number;
}

/**
 * Incremental page. With an id column the page is a keyset step on (cursor, id), which is
 * O(page) and loses nothing when several rows share a cursor value. Without one the run pages by
 * offset above a fixed lower bound, which is slower on big tables but still tie-safe. Rows with a
 * null cursor are never loaded: they could not be ordered or resumed from.
 */
export function incrementalStatement(
  config: PostgresConnectorConfig,
  cursorColumn: string,
  position: IncrementalPosition,
): SqlStatement {
  const cursor = column(cursorColumn);
  const select = `SELECT ${SOURCE_ALIAS}.*, ${cursor}::text AS ${quoteIdentifier(CURSOR_ALIAS)} ${fromClause(config.mode)}`;
  const predicates: string[] = [`${cursor} IS NOT NULL`];
  const params: (string | number)[] = [];

  if (config.idColumn) {
    const id = column(config.idColumn);
    if (position.lastCursor !== null && position.lastId !== null) {
      params.push(position.lastCursor, position.lastId);
      predicates.push(`(${cursor} > $1 OR (${cursor} = $1 AND ${id} > $2))`);
    } else if (position.lowerBound !== null) {
      params.push(position.lowerBound);
      predicates.push(`${cursor} > $1`);
    }
    params.push(config.pageSize);
    return {
      text: `${select} WHERE ${predicates.join(' AND ')} ORDER BY ${cursor}, ${id} LIMIT $${params.length}`,
      params,
    };
  }

  if (position.lowerBound !== null) {
    params.push(position.lowerBound);
    predicates.push(`${cursor} > $1`);
  }
  params.push(config.pageSize, position.offset);
  return {
    text: `${select} WHERE ${predicates.join(' AND ')} ORDER BY ${cursor} LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  };
}
