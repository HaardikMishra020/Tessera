import type { SchemaName } from '../src/registry';

/** At least one valid and one invalid input per schema (T1.5 acceptance). */
export const FIXTURES: Record<SchemaName, { valid: unknown[]; invalid: unknown[] }> = {
  semanticFieldType: { valid: ['money', 'reference'], invalid: ['string', 'Money', 42] },
  field: {
    valid: [
      { key: 'amount', name: 'Amount', type: 'money', currency: 'EUR' },
      { key: 'counterparty', name: 'Counterparty', type: 'reference', referenceTo: 'party' },
      {
        key: 'status',
        name: 'Status',
        type: 'category',
        options: { values: ['open', 'closed'], synonyms: { opened: 'open' } },
      },
    ],
    invalid: [
      { key: 'Amount', name: 'Amount', type: 'money' },
      { key: 'counterparty', name: 'Counterparty', type: 'reference' },
      { key: 'qty', name: 'Quantity', type: 'integer', unit: 'kg' },
      { key: 'status', name: 'Status', type: 'text', options: { values: [] } },
    ],
  },
  entityType: {
    valid: [
      {
        key: 'transaction',
        name: 'Transaction',
        archetype: 'transaction',
        fields: [
          { key: 'reference', name: 'Reference', type: 'text', required: true },
          { key: 'occurred_at', name: 'Date', type: 'date' },
          { key: 'amount', name: 'Amount', type: 'money' },
        ],
        naturalKey: ['reference'],
        timeField: 'occurred_at',
        readPermission: 'records.read_restricted',
      },
    ],
    invalid: [
      { key: 'thing', name: 'Thing', fields: [], naturalKey: [] },
      {
        key: 'thing',
        name: 'Thing',
        fields: [{ key: 'a', name: 'A', type: 'text' }],
        naturalKey: ['missing'],
      },
      {
        key: 'thing',
        name: 'Thing',
        fields: [{ key: 'a', name: 'A', type: 'text' }],
        naturalKey: ['a'],
        timeField: 'a',
      },
      {
        key: 'thing',
        name: 'Thing',
        fields: [
          { key: 'a', name: 'A', type: 'text' },
          { key: 'a', name: 'A again', type: 'text' },
        ],
        naturalKey: ['a'],
      },
    ],
  },
  archetype: {
    valid: [
      {
        key: 'item',
        name: 'Item',
        description: 'x',
        fields: [{ key: 'code', name: 'Code', type: 'text' }],
        naturalKey: ['code'],
      },
    ],
    invalid: [
      {
        key: 'vehicle',
        name: 'Vehicle',
        description: 'x',
        fields: [{ key: 'code', name: 'Code', type: 'text' }],
        naturalKey: ['code'],
      },
    ],
  },
  aiParser: {
    valid: [
      {
        kind: 'ai',
        entityType: 'transaction',
        instruction: 'Each row of the table is one record. Ignore balance rows.',
        fieldHints: {
          occurred_at: { description: 'Date column of the row', example: '2026-11-03' },
        },
        confidenceThreshold: 0.75,
      },
      { kind: 'ai', entityType: 'transaction', instruction: 'One record per row.' },
    ],
    invalid: [
      { kind: 'ai', entityType: 'transaction', instruction: '   ' },
      { kind: 'ai', entityType: 'transaction', instruction: 'x', confidenceThreshold: 1.5 },
      { kind: 'mapping', entityType: 'transaction', instruction: 'x' },
      { kind: 'ai', entityType: 'transaction', instruction: 'x', fieldHints: { Amount: {} } },
      { kind: 'ai', entityType: 'transaction', instruction: 'x', columns: [] },
    ],
  },
  mappingParser: {
    valid: [
      {
        kind: 'mapping',
        entityType: 'transaction',
        columns: [
          { source: 'Ref', target: 'reference', transforms: [{ op: 'trim' }] },
          {
            source: 'Date',
            target: 'occurred_at',
            transforms: [{ op: 'parse_date', format: 'dd/MM/yyyy' }],
          },
          {
            source: 'Amount',
            target: 'amount',
            transforms: [{ op: 'parse_number', decimal: ',' }],
          },
          { source: null, target: 'status', transforms: [{ op: 'default', value: 'open' }] },
        ],
        locale: {
          decimal: ',',
          dateFormat: 'dd/MM/yyyy',
          timezone: 'Europe/London',
          currency: 'GBP',
        },
      },
    ],
    invalid: [
      { kind: 'mapping', entityType: 'transaction', columns: [] },
      { kind: 'ai', entityType: 'transaction', columns: [{ source: 'A', target: 'a' }] },
      {
        kind: 'mapping',
        entityType: 'transaction',
        columns: [
          { source: 'A', target: 'a' },
          { source: 'B', target: 'a' },
        ],
      },
      {
        kind: 'mapping',
        entityType: 'transaction',
        columns: [{ source: 'A', target: 'a', transforms: [{ op: 'explode' }] }],
      },
    ],
  },
  metric: {
    valid: [
      {
        key: 'total_amount',
        name: 'Total amount',
        entityType: 'transaction',
        aggregation: 'sum',
        field: 'amount',
        format: { kind: 'money', currency: 'EUR' },
      },
      { key: 'transaction_count', name: 'Count', entityType: 'transaction', aggregation: 'count' },
      {
        key: 'average_ticket',
        name: 'Average ticket',
        formula: 'total_amount / transaction_count',
        format: { kind: 'number', decimals: 2 },
      },
    ],
    invalid: [
      { key: 'total_amount', name: 'Total amount', entityType: 'transaction', aggregation: 'sum' },
      { key: 'bad', name: 'Bad', formula: 'total_amount; drop table' },
      { key: 'x', name: 'X', entityType: 'transaction', aggregation: 'median', field: 'amount' },
    ],
  },
  dimension: {
    valid: [
      {
        key: 'transaction.category',
        name: 'Category',
        entityType: 'transaction',
        field: 'category',
      },
    ],
    invalid: [
      {
        key: 'transaction/category',
        name: 'Category',
        entityType: 'transaction',
        field: 'category',
      },
      { key: 'x', name: 'X' },
    ],
  },
  relation: {
    valid: [{ fromEntity: 'transaction', field: 'counterparty', toEntity: 'party' }],
    invalid: [{ fromEntity: 'transaction', toEntity: 'party' }],
  },
  semanticQuery: {
    valid: [
      { metrics: ['total_amount'], dimensions: ['transaction.category'] },
      {
        metrics: ['total_amount'],
        dimensions: [],
        filters: [
          { ref: 'transaction.category', op: 'in', value: ['a', 'b'] },
          { ref: 'transaction.amount', op: 'between', value: [1, 10] },
          { ref: 'transaction.note', op: 'is_null' },
        ],
        time: { from: '2026-01-01', to: '2026-02-01', grain: 'month' },
        orderBy: [{ ref: 'total_amount', dir: 'desc' }],
        limit: 100,
      },
    ],
    invalid: [
      { metrics: [], dimensions: [] },
      { metrics: ['x'], filters: [{ ref: 'a', op: 'in', value: 'not-an-array' }] },
      { metrics: ['x'], filters: [{ ref: 'a', op: 'eq' }] },
      { metrics: ['x'], limit: 10001 },
      { metrics: ['x'], time: { from: 'yesterday', to: '2026-01-01' } },
    ],
  },
  widget: {
    valid: [
      {
        type: 'kpi',
        x: 0,
        y: 0,
        w: 4,
        h: 2,
        query: { metrics: ['total_amount'] },
        options: { title: 'Total' },
      },
    ],
    invalid: [
      { type: 'kpi', x: 0, y: 0, w: 0, h: 2 },
      { type: 'kpi', x: 12, y: 0, w: 1, h: 1 },
    ],
  },
  page: {
    valid: [
      {
        kind: 'page',
        key: 'overview',
        permission: 'pages.view',
        filters: [{ dimension: 'transaction.category', type: 'in', label: 'Category' }],
        layout: { columns: 12 },
        widgets: [
          {
            type: 'kpi',
            x: 0,
            y: 0,
            w: 4,
            h: 2,
            query: { metrics: ['total_amount'], dimensions: [] },
            options: { title: 'Total amount' },
          },
          {
            type: 'bar',
            x: 4,
            y: 0,
            w: 8,
            h: 4,
            query: { metrics: ['total_amount'], dimensions: ['transaction.category'] },
            options: { title: 'Amount by category' },
          },
          {
            type: 'table',
            x: 0,
            y: 4,
            w: 12,
            h: 6,
            query: {
              metrics: ['total_amount', 'transaction_count'],
              dimensions: ['transaction.counterparty'],
              orderBy: [{ ref: 'total_amount', dir: 'desc' }],
              limit: 100,
            },
            options: {},
          },
        ],
      },
    ],
    invalid: [
      { kind: 'page', key: 'overview', widgets: [] },
      {
        kind: 'page',
        key: 'overview',
        permission: 'pages.view',
        widgets: [{ type: 'kpi', x: 8, y: 0, w: 8, h: 2, options: {} }],
      },
    ],
  },
  menu: {
    valid: [
      {
        kind: 'menu',
        key: 'main',
        items: [
          { label: 'Overview', pageKey: 'overview', permission: 'pages.view' },
          { label: 'More', children: [{ label: 'Detail', pageKey: 'detail' }] },
        ],
      },
    ],
    invalid: [
      { kind: 'menu', key: 'main', items: [{ pageKey: 'overview' }] },
      { kind: 'menu', key: 'Main', items: [] },
    ],
  },
  configObject: {
    valid: [
      { kind: 'menu', key: 'main', items: [] },
      {
        kind: 'filter_set',
        key: 'defaults',
        name: 'Defaults',
        filters: [{ dimension: 'transaction.category', type: 'in', label: 'Category' }],
      },
    ],
    invalid: [
      { kind: 'dashboard', key: 'x' },
      { kind: 'filter_set', key: 'defaults', name: 'Defaults', filters: [] },
      { kind: 'fx_rates', key: 'rates', name: 'Rates', baseCurrency: 'GBP', rates: [] },
    ],
  },
  fxRates: {
    valid: [
      {
        kind: 'fx_rates',
        key: 'rates',
        name: 'Exchange rates',
        baseCurrency: 'GBP',
        rates: [
          { currency: 'EUR', validFrom: '2026-01-01', rate: '0.8571' },
          { currency: 'EUR', validFrom: '2026-02-01', rate: '0.86' },
          { currency: 'USD', validFrom: '2026-01-01', rate: '0.79' },
        ],
      },
    ],
    invalid: [
      // The base currency takes no rate.
      {
        kind: 'fx_rates',
        key: 'rates',
        name: 'Rates',
        baseCurrency: 'GBP',
        rates: [{ currency: 'GBP', validFrom: '2026-01-01', rate: '1' }],
      },
      // Two rates of one currency from the same day.
      {
        kind: 'fx_rates',
        key: 'rates',
        name: 'Rates',
        baseCurrency: 'GBP',
        rates: [
          { currency: 'EUR', validFrom: '2026-01-01', rate: '0.85' },
          { currency: 'EUR', validFrom: '2026-01-01', rate: '0.86' },
        ],
      },
      // Rates are decimal strings above zero, dates are calendar dates, codes are ISO 4217.
      {
        kind: 'fx_rates',
        key: 'rates',
        name: 'Rates',
        baseCurrency: 'GBP',
        rates: [{ currency: 'EUR', validFrom: '2026-01-01', rate: 0.85 }],
      },
      {
        kind: 'fx_rates',
        key: 'rates',
        name: 'Rates',
        baseCurrency: 'GBP',
        rates: [{ currency: 'EUR', validFrom: '2026-01-01', rate: '0' }],
      },
      {
        kind: 'fx_rates',
        key: 'rates',
        name: 'Rates',
        baseCurrency: 'GBP',
        rates: [{ currency: 'EUR', validFrom: '2026-02-30', rate: '0.85' }],
      },
      {
        kind: 'fx_rates',
        key: 'rates',
        name: 'Rates',
        baseCurrency: 'gbp',
        rates: [{ currency: 'EUR', validFrom: '2026-01-01', rate: '0.85' }],
      },
      { kind: 'fx_rates', key: 'rates', name: 'Rates', baseCurrency: 'GBP', rates: [] },
    ],
  },
  tenantSettings: {
    valid: [{}, { reportingCurrency: 'GBP' }, { reportingCurrency: 'EUR', other: true }],
    invalid: [{ reportingCurrency: 'pounds' }, { reportingCurrency: 826 }],
  },
  schedule: {
    valid: [
      { kind: 'manual' },
      { kind: 'interval', everyMinutes: 15, timezone: 'Europe/London', paused: false },
      { kind: 'cron', expression: '0 6 * * 1-5', timezone: 'America/New_York' },
      { kind: 'cron', expression: '*/5 * * * *', paused: true },
    ],
    invalid: [
      { kind: 'interval', everyMinutes: 4 },
      { kind: 'interval', everyMinutes: 1441 },
      { kind: 'interval', everyMinutes: 15, timezone: 'Mars/Olympus' },
      { kind: 'cron', expression: '0 6 * *' },
      { kind: 'cron', expression: 'rm -rf *' },
      { kind: 'hourly' },
    ],
  },
  sourceHealth: {
    valid: ['healthy', 'warning', 'failing', 'unknown'],
    invalid: ['ok', 'Healthy', 1],
  },
  dataSourceInput: {
    valid: [
      { name: 'Shared sheet', connector: 'google_sheets', config: { url: 'https://x.test' } },
      {
        name: 'Accounts API',
        connector: 'rest',
        stream: 'items',
        config: { url: 'https://api.test', auth: { kind: 'bearer', token: 't' } },
        schedule: { kind: 'interval', everyMinutes: 30 },
      },
    ],
    invalid: [
      { name: '', connector: 'rest', config: {} },
      { name: 'X', connector: 'REST', config: {} },
      { name: 'X', connector: 'rest', stream: 'Items', config: {} },
      { name: 'X', connector: 'rest', config: {}, schedule: { kind: 'interval' } },
    ],
  },
  generationRequest: {
    valid: [
      { kind: 'page', instruction: 'A page of total amount by category per month' },
      { kind: 'auto', instruction: 'A dashboard by region' },
      { kind: 'mapping', sourceId: '00000000-0000-4000-8000-000000000001' },
      {
        kind: 'mapping',
        sourceId: '00000000-0000-4000-8000-000000000001',
        entityType: 'movement',
        instruction: 'Dates are day first',
      },
    ],
    invalid: [
      { kind: 'page', instruction: '' },
      { kind: 'mapping' },
      { kind: 'page', instruction: 'x', sourceId: '00000000-0000-4000-8000-000000000001' },
      { kind: 'role', instruction: 'make me an admin' },
      { kind: 'metric', instruction: 'x'.repeat(4001) },
    ],
  },
  proposal: {
    valid: [
      {
        explanation: 'Adds a largest amount metric.',
        objects: [
          {
            kind: 'metric',
            document: {
              key: 'largest_amount',
              name: 'Largest amount',
              entityType: 'movement',
              aggregation: 'max',
              field: 'amount',
            },
          },
        ],
      },
      {
        explanation: 'Maps the sample columns.',
        objects: [
          {
            kind: 'mapping',
            sourceId: '00000000-0000-4000-8000-000000000001',
            document: {
              kind: 'mapping',
              entityType: 'movement',
              columns: [{ source: 'Ref', target: 'reference' }],
            },
          },
        ],
      },
    ],
    invalid: [
      { explanation: 'nothing', objects: [] },
      { explanation: 'x', objects: [{ kind: 'role', document: { name: 'Admin' } }] },
      {
        explanation: 'mapping without source',
        objects: [
          {
            kind: 'mapping',
            document: { kind: 'mapping', entityType: 'm', columns: [{ source: 'a', target: 'b' }] },
          },
        ],
      },
    ],
  },
  proposalWire: {
    valid: [
      {
        explanation: 'A page.',
        objects: [
          {
            kind: 'page',
            page: {
              key: 'by_category',
              permission: 'pages.view',
              widgets: [
                {
                  type: 'kpi_card',
                  x: 0,
                  y: 0,
                  w: 4,
                  h: 2,
                  query: { metrics: ['total_amount'] },
                  options: [{ key: 'title', valueJson: '"Total"' }],
                },
              ],
            },
          },
        ],
      },
      {
        explanation: 'A mapping.',
        objects: [
          {
            kind: 'mapping',
            mapping: {
              entityType: 'movement',
              columns: [
                {
                  source: 'Status',
                  target: 'status',
                  transforms: [{ op: 'map_value', map: [{ from: 'Paid', to: 'paid' }] }],
                },
              ],
            },
          },
        ],
      },
    ],
    invalid: [
      { explanation: 'x', objects: [] },
      { explanation: 'x', objects: [{ kind: 'permission', permission: { key: 'a.b' } }] },
      {
        explanation: 'open map',
        objects: [
          {
            kind: 'page',
            page: {
              key: 'p',
              permission: 'pages.view',
              widgets: [{ type: 't', x: 0, y: 0, w: 1, h: 1, options: { title: 'x' } }],
            },
          },
        ],
      },
    ],
  },
  configImport: {
    valid: [
      {
        dimensions: [
          { key: 'example.category', name: 'Category', entityType: 'example', field: 'category' },
        ],
        metrics: [
          { key: 'example_count', name: 'Examples', entityType: 'example', aggregation: 'count' },
        ],
      },
      // Documents are not checked by the bundle: each kind's schema reports its own issues.
      { pages: [{ anything: true }] },
    ],
    invalid: [
      {},
      { dimensions: [] },
      { widgets: [{ key: 'x' }] },
      { metrics: { key: 'x' } },
      { dimensions: Array.from({ length: 201 }, () => ({})) },
      {
        dimensions: Array.from({ length: 200 }, () => ({})),
        metrics: Array.from({ length: 200 }, () => ({})),
        pages: Array.from({ length: 101 }, () => ({})),
      },
    ],
  },
};
