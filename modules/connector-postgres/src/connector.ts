import {
  DEFAULT_STREAM,
  fetchedRecord,
  type ConnectorDefinition,
  type ConnectorStream,
  type ConnectorTestResult,
  type FetchPage,
} from '@tessera/connector-sdk';
import postgres, { type ReservedSql, type Sql } from 'postgres';
import {
  postgresConfigSchema,
  readCheckpoint,
  type PostgresCheckpoint,
  type PostgresConnectorConfig,
} from './config';
import { describeFailure, describeTarget } from './errors';
import {
  CURSOR_ALIAS,
  fullRefreshStatement,
  incrementalStatement,
  probeStatement,
  type IncrementalPosition,
  type SqlStatement,
} from './sql';
import { rowExternalId, rowToPayload } from './values';

export const POSTGRES_CONNECTOR_KEY = 'postgres';

type Row = Record<string, unknown>;

/**
 * One connection for one connector call. Everything runs inside a single read-only,
 * repeatable-read transaction with a statement timeout, so a run reads a consistent snapshot and
 * can never change the source, whatever the configured SQL says (R2.14).
 */
class ReadOnlySession {
  private constructor(
    private readonly pool: Sql,
    private readonly connection: ReservedSql,
  ) {}

  static async open(config: PostgresConnectorConfig): Promise<ReadOnlySession> {
    const pool = postgres(config.connectionString, {
      max: 1,
      onnotice: () => undefined,
      connect_timeout: Math.max(5, Math.ceil(config.statementTimeoutMs / 1000)),
    });
    let connection: ReservedSql | undefined;
    try {
      connection = await pool.reserve();
      await connection.unsafe('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      // The timeout is a validated integer, and SET LOCAL takes no bind parameters.
      await connection.unsafe(`SET LOCAL statement_timeout = ${config.statementTimeoutMs}`);
      return new ReadOnlySession(pool, connection);
    } catch (error) {
      connection?.release();
      await pool.end({ timeout: 5 }).catch(() => undefined);
      throw error;
    }
  }

  query(statement: SqlStatement) {
    return this.connection.unsafe<Row[]>(statement.text, [...statement.params]);
  }

  async close(): Promise<void> {
    try {
      await this.connection.unsafe('ROLLBACK');
    } catch {
      // The connection may already be gone; the pool is closed next either way.
    }
    this.connection.release();
    await this.pool.end({ timeout: 5 }).catch(() => undefined);
  }
}

function assertStream(stream: string): void {
  if (stream !== DEFAULT_STREAM) {
    throw new Error(
      `The Postgres connector exposes one stream, "${DEFAULT_STREAM}", not "${stream}"`,
    );
  }
}

function toRecords(rows: readonly Row[], idColumn: string | undefined) {
  return rows.map((row) => fetchedRecord(rowToPayload(row), rowExternalId(row, idColumn)));
}

async function* fullRefresh(
  session: ReadOnlySession,
  config: PostgresConnectorConfig,
): AsyncGenerator<FetchPage> {
  let offset = 0;
  for (;;) {
    const rows = await session.query(fullRefreshStatement(config, offset));
    const done = rows.length < config.pageSize;
    yield { records: toRecords(rows, config.idColumn), checkpoint: null, done };
    if (done) return;
    offset += rows.length;
  }
}

function cursorText(row: Row): string {
  const value = row[CURSOR_ALIAS];
  if (typeof value !== 'string') {
    throw new Error('The cursor column produced no text value; it cannot be used as a checkpoint');
  }
  return value;
}

async function* incremental(
  session: ReadOnlySession,
  config: PostgresConnectorConfig,
  cursorColumn: string,
  stored: PostgresCheckpoint | null,
): AsyncGenerator<FetchPage> {
  const position: IncrementalPosition = {
    lowerBound: stored?.value ?? null,
    lastCursor: null,
    lastId: null,
    offset: 0,
  };
  let checkpoint: PostgresCheckpoint | null = stored;
  for (;;) {
    const rows = await session.query(incrementalStatement(config, cursorColumn, position));
    const last = rows.at(-1);
    if (last !== undefined) {
      position.lastCursor = cursorText(last);
      position.lastId = rowExternalId(last, config.idColumn);
      position.offset += rows.length;
      checkpoint = { column: cursorColumn, value: position.lastCursor };
    }
    const done = rows.length < config.pageSize;
    yield { records: toRecords(rows, config.idColumn), checkpoint, done };
    if (done) return;
  }
}

function pluralise(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

export const postgresConnector: ConnectorDefinition<PostgresConnectorConfig> = {
  key: POSTGRES_CONNECTOR_KEY,
  name: 'PostgreSQL database',
  description:
    'Reads a table or a read-only query from a PostgreSQL database, in pages, with an optional cursor column for incremental loads.',
  configSchema: postgresConfigSchema,
  secretFields: ['connectionString'],

  async test(config): Promise<ConnectorTestResult> {
    let session: ReadOnlySession | undefined;
    try {
      session = await ReadOnlySession.open(config);
      await session.query({ text: 'SELECT 1', params: [] });
      const probe = await session.query(probeStatement(config.mode));
      return {
        ok: true,
        message: `Connected to ${describeTarget(config.connectionString)}; the source query returns ${pluralise(probe.columns.length, 'column')}.`,
      };
    } catch (error) {
      return { ok: false, message: describeFailure(error, config) };
    } finally {
      await session?.close();
    }
  },

  async discoverStreams(config): Promise<ConnectorStream[]> {
    const { mode } = config;
    return [
      mode.kind === 'table'
        ? {
            key: DEFAULT_STREAM,
            name: `${mode.schema}.${mode.table}`,
            description: 'Every row of the table',
          }
        : { key: DEFAULT_STREAM, name: 'query', description: 'Every row the query returns' },
    ];
  },

  async describeSchema(config, stream): Promise<{ columns: string[] }> {
    assertStream(stream);
    const session = await ReadOnlySession.open(config);
    try {
      const probe = await session.query(probeStatement(config.mode));
      return { columns: probe.columns.map((c) => c.name) };
    } finally {
      await session.close();
    }
  },

  async *fetch(config, stream, checkpoint): AsyncIterable<FetchPage> {
    assertStream(stream);
    const session = await ReadOnlySession.open(config);
    try {
      if (config.cursorColumn) {
        yield* incremental(
          session,
          config,
          config.cursorColumn,
          readCheckpoint(checkpoint, config.cursorColumn),
        );
      } else {
        yield* fullRefresh(session, config);
      }
    } finally {
      await session.close();
    }
  },
};
