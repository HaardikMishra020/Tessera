/**
 * The configuration the demo tenant is built from (Spec 02, R2.19): entity types from the
 * archetypes, the mapping parsers for the two Spec 01 CSV fixtures, the semantic definitions, two
 * pages and the menu. Data only; `seedDemo` writes it through the repositories. Everything here
 * is tenant configuration in the platform's own vocabulary, nothing is a platform concept.
 */
import {
  ARCHETYPES,
  entityTypeSchema,
  fieldSchema,
  type Dimension,
  type EntityType,
  type FxRates,
  type MappingParserInput,
  type Menu,
  type Metric,
  type PageInput,
} from '@tessera/schemas';

export const DEMO_TENANT = { slug: 'demo', name: 'Demo organisation' } as const;

/** The demo tenant reports in pounds (R2.22): every money metric converts into GBP. */
export const DEMO_REPORTING_CURRENCY = 'GBP';

/**
 * Monthly EUR rates in pounds from January 2025 to December 2026, published as the demo's rate
 * table. The fixtures run from December 2025 and the stand-in adds rows dated on the day of each
 * seed, so every amount has a rate on or before its date and no total carries a warning.
 */
const EUR_PER_MONTH = [
  '0.8352',
  '0.8297',
  '0.8361',
  '0.8509',
  '0.8434',
  '0.8478',
  '0.8561',
  '0.8619',
  '0.8583',
  '0.8645',
  '0.8702',
  '0.8667',
  '0.8598',
  '0.8541',
  '0.8612',
  '0.8689',
  '0.8724',
  '0.8655',
  '0.8590',
  '0.8633',
  '0.8701',
  '0.8748',
  '0.8716',
  '0.8682',
] as const;

export const DEMO_FX_RATES: FxRates = {
  kind: 'fx_rates',
  key: 'reporting_rates',
  name: 'Reporting rates',
  baseCurrency: DEMO_REPORTING_CURRENCY,
  rates: EUR_PER_MONTH.map((rate, i) => ({
    currency: 'EUR',
    validFrom: `${2025 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}-01`,
    rate,
  })),
};

export const DEMO_USERS = [
  { email: 'admin@demo.local', roleName: 'Tenant Admin' },
  { email: 'viewer@demo.local', roleName: 'Viewer' },
] as const;

/** `region` is the one field the demo adds to the party archetype: the by-region page groups on it. */
export const PARTY_REGION_FIELD = {
  key: 'region',
  name: 'Region',
  type: 'category',
} as const;

function fromArchetype(key: keyof typeof ARCHETYPES, extraFields: EntityType['fields'] = []) {
  const template = ARCHETYPES[key];
  return entityTypeSchema.parse({
    key: template.key,
    name: template.name,
    description: template.description,
    archetype: template.key,
    fields: [...template.fields, ...extraFields],
    naturalKey: template.naturalKey,
    ...(template.timeField ? { timeField: template.timeField } : {}),
  });
}

/** In dependency order: `transaction` references `party` and `item`. */
export function demoEntityTypes(): EntityType[] {
  return [
    fromArchetype('party', [fieldSchema.parse(PARTY_REGION_FIELD)]),
    fromArchetype('item'),
    fromArchetype('transaction'),
  ];
}

export interface DemoUpload {
  entityType: string;
  /** File name under `fixtures/`. */
  file: string;
  mapping: MappingParserInput;
}

/** Parties first so the transactions' `counterparty` references resolve by natural key. */
export const DEMO_UPLOADS: readonly DemoUpload[] = [
  {
    entityType: 'party',
    file: 'parties.csv',
    mapping: {
      kind: 'mapping',
      entityType: 'party',
      columns: [
        { source: 'Identifier', target: 'identifier', transforms: [{ op: 'trim' }] },
        { source: 'Name', target: 'name', transforms: [{ op: 'trim' }] },
        { source: 'Type', target: 'party_type', transforms: [{ op: 'trim' }, { op: 'lower' }] },
        { source: 'Region', target: 'region', transforms: [{ op: 'trim' }, { op: 'lower' }] },
      ],
    },
  },
  {
    entityType: 'transaction',
    file: 'transactions-500.csv',
    mapping: {
      kind: 'mapping',
      entityType: 'transaction',
      columns: [
        { source: 'Reference', target: 'reference', transforms: [{ op: 'trim' }] },
        {
          source: 'Date',
          target: 'occurred_at',
          transforms: [{ op: 'trim' }, { op: 'parse_date', format: 'dd/MM/yyyy' }],
        },
        {
          // Amount and Currency feed one money field: normalisation reads the ISO code from the text.
          source: 'Amount',
          target: 'amount',
          transforms: [{ op: 'trim' }, { op: 'concat', columns: ['Currency'], separator: ' ' }],
        },
        { source: 'Counterparty', target: 'counterparty', transforms: [{ op: 'trim' }] },
        { source: 'Category', target: 'category', transforms: [{ op: 'trim' }, { op: 'lower' }] },
      ],
      locale: { decimal: '.', dateFormat: 'dd/MM/yyyy', timezone: 'UTC', currency: 'GBP' },
    },
  },
];

export const DEMO_DIMENSIONS: readonly Dimension[] = [
  { key: 'transaction.category', name: 'Category', entityType: 'transaction', field: 'category' },
  { key: 'transaction.occurred_at', name: 'Date', entityType: 'transaction', field: 'occurred_at' },
  {
    key: 'transaction.counterparty',
    name: 'Counterparty',
    entityType: 'transaction',
    field: 'counterparty',
  },
  { key: 'party.region', name: 'Region', entityType: 'party', field: 'region' },
];

export const DEMO_METRICS: readonly Metric[] = [
  {
    key: 'total_amount',
    name: 'Total amount',
    entityType: 'transaction',
    aggregation: 'sum',
    field: 'amount',
    format: { kind: 'money', currency: 'GBP' },
  },
  {
    key: 'record_count',
    name: 'Records',
    entityType: 'transaction',
    aggregation: 'count',
    format: { kind: 'number', decimals: 0 },
  },
  {
    key: 'average_amount',
    name: 'Average amount',
    formula: 'total_amount / record_count',
    format: { kind: 'money', currency: 'GBP' },
  },
];

/** Wide enough for the CSV (2026) and the live sources (the year before the fixtures' anchor date). */
const DEMO_TIME_RANGE = { from: '2025-12-01', to: '2027-01-01' } as const;

export const DEMO_OVERVIEW_PAGE: PageInput = {
  kind: 'page',
  key: 'overview',
  title: 'Overview',
  permission: 'pages.view',
  filters: [
    { dimension: 'transaction.category', type: 'in', label: 'Category' },
    { dimension: 'transaction.occurred_at', type: 'date_range', label: 'Period' },
  ],
  layout: { columns: 12 },
  widgets: [
    {
      type: 'filter_bar',
      x: 0,
      y: 0,
      w: 12,
      h: 2,
      options: {
        filters: [
          { type: 'select', dimension: 'transaction.category', label: 'Category' },
          { type: 'date_range', dimension: 'transaction.occurred_at', label: 'Period' },
        ],
      },
    },
    {
      type: 'kpi_card',
      x: 0,
      y: 2,
      w: 3,
      h: 3,
      query: { metrics: ['total_amount'], dimensions: [] },
      options: { title: 'Total amount', caption: 'Selected period' },
    },
    {
      type: 'kpi_card',
      x: 3,
      y: 2,
      w: 3,
      h: 3,
      query: { metrics: ['record_count'], dimensions: [] },
      options: { title: 'Records', caption: 'Selected period' },
    },
    {
      type: 'kpi_card',
      x: 6,
      y: 2,
      w: 3,
      h: 3,
      query: { metrics: ['average_amount'], dimensions: [] },
      options: { title: 'Average amount', caption: 'Selected period' },
    },
    {
      type: 'line_chart',
      x: 0,
      y: 5,
      w: 8,
      h: 6,
      query: {
        metrics: ['total_amount'],
        dimensions: [],
        time: { field: 'transaction.occurred_at', grain: 'month', ...DEMO_TIME_RANGE },
      },
      options: { title: 'Total amount by month' },
    },
    {
      type: 'bar_chart',
      x: 8,
      y: 5,
      w: 4,
      h: 6,
      query: {
        metrics: ['total_amount'],
        dimensions: ['transaction.category'],
        orderBy: [{ ref: 'total_amount', dir: 'desc' }],
        limit: 10,
      },
      options: { title: 'By category', orientation: 'horizontal' },
    },
    {
      type: 'table',
      x: 0,
      y: 11,
      w: 12,
      h: 8,
      query: {
        metrics: ['total_amount', 'record_count'],
        dimensions: ['transaction.counterparty'],
        orderBy: [{ ref: 'total_amount', dir: 'desc' }],
        limit: 100,
      },
      options: { title: 'By counterparty', pageSize: 25 },
    },
  ],
};

/** Groups transactions by a field of the party they reference: the relation the archetype carries. */
export const DEMO_BY_REGION_PAGE: PageInput = {
  kind: 'page',
  key: 'by_region',
  title: 'By region',
  permission: 'pages.view',
  filters: [{ dimension: 'transaction.occurred_at', type: 'date_range', label: 'Period' }],
  layout: { columns: 12 },
  widgets: [
    {
      type: 'filter_bar',
      x: 0,
      y: 0,
      w: 12,
      h: 2,
      options: {
        filters: [{ type: 'date_range', dimension: 'transaction.occurred_at', label: 'Period' }],
      },
    },
    {
      type: 'bar_chart',
      x: 0,
      y: 2,
      w: 6,
      h: 6,
      query: {
        metrics: ['total_amount'],
        dimensions: ['party.region'],
        orderBy: [{ ref: 'total_amount', dir: 'desc' }],
      },
      options: { title: 'Total amount by region' },
    },
    {
      type: 'table',
      x: 6,
      y: 2,
      w: 6,
      h: 6,
      query: {
        metrics: ['total_amount', 'record_count', 'average_amount'],
        dimensions: ['party.region'],
        orderBy: [{ ref: 'total_amount', dir: 'desc' }],
      },
      options: { title: 'By region' },
    },
  ],
};

export const DEMO_PAGES: readonly PageInput[] = [DEMO_OVERVIEW_PAGE, DEMO_BY_REGION_PAGE];

export const DEMO_MENU: Menu = {
  kind: 'menu',
  key: 'main',
  items: [
    { label: 'Overview', pageKey: 'overview' },
    { label: 'By region', pageKey: 'by_region' },
  ],
};
