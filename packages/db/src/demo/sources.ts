/**
 * The live data sources of the demo tenant (Spec 02, R2.19): a REST API and a database, both
 * stand-ins the demo environment runs locally (R2.20), and the parties either from a public Google
 * Sheet (`DEMO_SHEET_URL`) or, when none is configured, from the REST stand-in. Data only;
 * `seedDemo` validates each configuration with the connector's own schema, encrypts the secret
 * fields and writes the rows through the repositories, exactly as `POST /sources` does.
 */
import { scheduleSchema, type MappingParserInput, type Schedule } from '@tessera/schemas';

export interface DemoSourceEnv {
  /** Origin of the REST stand-in, for example `http://localhost:4500` (`DEMO_SERVER_PORT`). */
  demoServerUrl: string;
  /** Connection string the database stand-in is read with: the local `DATABASE_URL`. */
  databaseUrl: string;
  /** A Google Sheet shared by link with columns `identifier`, `name`, `region`; empty means none. */
  sheetUrl?: string | undefined;
}

export interface DemoLiveSource {
  /** The source's name, which is also what makes the seed idempotent. */
  name: string;
  /** Connector key (`data_sources.connector_type`). */
  connector: string;
  stream: string;
  /** Plaintext configuration; the seed encrypts the connector's secret fields before insert. */
  config: unknown;
  schedule: Schedule;
  entityType: string;
  mapping: MappingParserInput;
  /**
   * Whether a rerun of the seed runs the source again. The database stand-in gains rows on every
   * rerun, so running it shows the incremental pickup; the others ran once and wait for the
   * scheduler or "Run now".
   */
  runOnRerun: boolean;
}

export const DEMO_SOURCE_NAMES = {
  movementsApi: 'Movements API',
  movementsDatabase: 'Movements database',
  partiesSheet: 'Parties sheet',
  partiesApi: 'Parties API',
} as const;

/** The CSV upload's locale, minus the day-first date format: the live sources send ISO dates. */
const LIVE_LOCALE = {
  decimal: '.',
  dateFormat: 'yyyy-MM-dd',
  timezone: 'UTC',
  currency: 'GBP',
} as const;

/**
 * Field names of `fixtures/demo/movements.json` and of `demo_source.movements` are identical, so
 * one mapping serves both; the table has no `quantity` column, hence the flag.
 */
function movementMapping(withQuantity: boolean): MappingParserInput {
  return {
    kind: 'mapping',
    entityType: 'transaction',
    columns: [
      { source: 'reference', target: 'reference', transforms: [{ op: 'trim' }] },
      { source: 'occurred_at', target: 'occurred_at', transforms: [{ op: 'trim' }] },
      {
        // Amount and currency feed one money field, as the CSV upload does it.
        source: 'amount',
        target: 'amount',
        transforms: [{ op: 'trim' }, { op: 'concat', columns: ['currency'], separator: ' ' }],
      },
      { source: 'counterparty', target: 'counterparty', transforms: [{ op: 'trim' }] },
      { source: 'category', target: 'category', transforms: [{ op: 'trim' }, { op: 'lower' }] },
      ...(withQuantity
        ? [{ source: 'quantity', target: 'quantity', transforms: [{ op: 'trim' as const }] }]
        : []),
    ],
    locale: LIVE_LOCALE,
  };
}

const PARTY_MAPPING: MappingParserInput = {
  kind: 'mapping',
  entityType: 'party',
  columns: [
    { source: 'identifier', target: 'identifier', transforms: [{ op: 'trim' }] },
    { source: 'name', target: 'name', transforms: [{ op: 'trim' }] },
    { source: 'region', target: 'region', transforms: [{ op: 'trim' }, { op: 'lower' }] },
  ],
  locale: LIVE_LOCALE,
};

/**
 * In run order: the parties first, so the movements' `counterparty` references resolve by the
 * party natural key, then the two movement sources.
 */
export function demoLiveSources(env: DemoSourceEnv): DemoLiveSource[] {
  const base = env.demoServerUrl.replace(/\/+$/, '');
  const parties: DemoLiveSource = env.sheetUrl
    ? {
        name: DEMO_SOURCE_NAMES.partiesSheet,
        connector: 'google_sheets',
        stream: 'default',
        config: { url: env.sheetUrl, headerRow: 1, idColumn: 'identifier' },
        schedule: scheduleSchema.parse({ kind: 'manual' }),
        entityType: 'party',
        mapping: PARTY_MAPPING,
        runOnRerun: false,
      }
    : {
        name: DEMO_SOURCE_NAMES.partiesApi,
        connector: 'rest_api',
        stream: 'default',
        config: {
          url: `${base}/api/parties`,
          method: 'GET',
          auth: { kind: 'none' },
          recordsPath: '',
          idField: 'identifier',
          pagination: { kind: 'none' },
        },
        schedule: scheduleSchema.parse({ kind: 'manual' }),
        entityType: 'party',
        mapping: PARTY_MAPPING,
        runOnRerun: false,
      };
  return [
    parties,
    {
      name: DEMO_SOURCE_NAMES.movementsApi,
      connector: 'rest_api',
      stream: 'default',
      config: {
        url: `${base}/api/movements`,
        method: 'GET',
        auth: { kind: 'none' },
        recordsPath: 'items',
        idField: 'id',
        pagination: { kind: 'page', param: 'page', start: 1, sizeParam: 'size', size: 100 },
      },
      schedule: scheduleSchema.parse({ kind: 'interval', everyMinutes: 15 }),
      entityType: 'transaction',
      mapping: movementMapping(true),
      runOnRerun: false,
    },
    {
      name: DEMO_SOURCE_NAMES.movementsDatabase,
      connector: 'postgres',
      stream: 'default',
      config: {
        connectionString: env.databaseUrl,
        mode: { kind: 'table', schema: 'demo_source', table: 'movements' },
        cursorColumn: 'updated_at',
        idColumn: 'id',
      },
      schedule: scheduleSchema.parse({ kind: 'interval', everyMinutes: 5 }),
      entityType: 'transaction',
      mapping: movementMapping(false),
      runOnRerun: true,
    },
  ];
}
