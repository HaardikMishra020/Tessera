import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HOST_A, HOST_B, startHarness, type Harness } from './harness';

/**
 * Currency-aware money metrics through the API (Spec 02, R2.22 and R2.23): a split by currency
 * without a rate table, conversion into the tenant's reporting currency with one, the warning for
 * amounts without a rate, the `fx_rates` configuration kind, and a cache that never serves a
 * result computed under other rates.
 */
let h: Harness;
let adminA: string;
let viewerA: string;
let adminB: string;

const movement = {
  key: 'movement',
  name: 'Movement',
  fields: [
    { key: 'reference', name: 'Ref', type: 'text', required: true },
    { key: 'occurred_on', name: 'Occurred on', type: 'date', required: true },
    { key: 'value', name: 'Value', type: 'money' },
  ],
  naturalKey: ['reference'],
  timeField: 'occurred_on',
};

const rates = (eurRate: string) => ({
  kind: 'fx_rates',
  key: 'reporting',
  name: 'Reporting rates',
  baseCurrency: 'GBP',
  rates: [{ currency: 'EUR', validFrom: '2026-02-01', rate: eurRate }],
});

async function query(cookie: string, body: object, host = HOST_A) {
  const res = await h.as(host, cookie).post('/semantic/query').send(body);
  expect(res.status).toBe(200);
  return res.body as {
    columns: Record<string, unknown>[];
    rows: Record<string, unknown>[];
    warnings: { code: string; currency: string; missingFrom: string; message: string }[];
    cache: string;
  };
}

async function publishRates(eurRate: string): Promise<void> {
  const saved = await h.as(HOST_A, adminA).put('/config/fx-rates/reporting').send(rates(eurRate));
  expect(saved.status).toBe(200);
  const published = await h.as(HOST_A, adminA).post('/config/fx-rates/reporting/publish');
  expect(published.status).toBe(200);
}

beforeAll(async () => {
  h = await startHarness();
  adminA = await h.signIn(HOST_A, 'admin@tenant-a.local');
  viewerA = await h.signIn(HOST_A, 'viewer@tenant-a.local');
  adminB = await h.signIn(HOST_B, 'admin@tenant-b.local');
  expect((await h.as(HOST_A, adminA).post('/entity-types').send(movement)).status).toBe(201);
  const created = await h
    .as(HOST_A, adminA)
    .post('/entity-types/movement/records')
    .send({
      records: [
        { reference: 'M-1', occurred_on: '2026-01-15', value: { amount: '100', currency: 'EUR' } },
        { reference: 'M-2', occurred_on: '2026-02-15', value: { amount: '200', currency: 'EUR' } },
        { reference: 'M-3', occurred_on: '2026-02-20', value: { amount: '50', currency: 'GBP' } },
      ],
    });
  expect(created.body).toMatchObject({ created: 3, rejected: 0 });
  const metric = await h
    .as(HOST_A, adminA)
    .put('/semantic/definitions/metrics/total_value')
    .send({
      key: 'total_value',
      name: 'Total value',
      entityType: 'movement',
      aggregation: 'sum',
      field: 'value',
      format: { kind: 'money', currency: 'GBP' },
    });
  expect(metric.status).toBe(200);
});
afterAll(async () => {
  await h?.stop();
});

describe('money metrics without a rate table (R2.22)', () => {
  it('split by currency, with the currency column named on the money column', async () => {
    const body = await query(viewerA, {
      metrics: ['total_value'],
      orderBy: [{ ref: 'currency', dir: 'asc' }],
    });
    expect(body.columns).toEqual([
      { key: 'currency', kind: 'dimension', type: 'category', role: 'currency' },
      {
        key: 'total_value',
        kind: 'metric',
        type: 'money',
        format: { kind: 'money' },
        currencyColumn: 'currency',
      },
    ]);
    expect(body.rows.map((r) => [r['currency'], Number(r['total_value'])])).toEqual([
      ['EUR', 300],
      ['GBP', 50],
    ]);
    expect(body.warnings).toEqual([]);
  });
});

describe('rate tables as configuration (fx_rates)', () => {
  it('are validated by their schema and saved and published like any configuration object', async () => {
    const invalid = await h
      .as(HOST_A, adminA)
      .put('/config/fx-rates/reporting')
      .send({ ...rates('0.85'), rates: [{ currency: 'EUR', validFrom: '2026-02-30', rate: 'x' }] });
    expect(invalid.status).toBe(400);
    expect(
      (await h.as(HOST_A, viewerA).put('/config/fx-rates/reporting').send(rates('0.85'))).status,
    ).toBe(403);
    await publishRates('0.85');
    const listed = await h.as(HOST_A, adminA).get('/config/fx-rates');
    expect(listed.body.map((r: { key: string; name: string }) => [r.key, r.name])).toEqual([
      ['reporting', 'Reporting rates'],
    ]);
    // Tenant B sees none of it.
    expect((await h.as(HOST_B, adminB).get('/config/fx-rates')).body).toEqual([]);
  });

  it('do not convert until the tenant has a reporting currency', async () => {
    const body = await query(viewerA, { metrics: ['total_value'] });
    expect(body.columns.map((c) => c['key'])).toEqual(['currency', 'total_value']);
  });
});

describe('money metrics with a reporting currency and a rate table (R2.22, R2.23)', () => {
  beforeAll(async () => {
    await h.tdb.admin`
      UPDATE tenants SET settings = settings || '{"reportingCurrency":"GBP"}'::jsonb
      WHERE slug = 'tenant-a'`;
  });

  it('convert at the record date and warn about the amount without a rate', async () => {
    const body = await query(viewerA, { metrics: ['total_value'] });
    expect(body.columns).toEqual([
      {
        key: 'total_value',
        kind: 'metric',
        type: 'money',
        format: { kind: 'money' },
        currency: 'GBP',
      },
    ]);
    // EUR 200 at 0.85 plus GBP 50; the January EUR 100 predates the first EUR rate.
    expect(Number(body.rows[0]?.['total_value'])).toBeCloseTo(220, 6);
    expect(body.warnings).toEqual([
      {
        code: 'fx_rate_missing',
        currency: 'EUR',
        missingFrom: '2026-01-15',
        message:
          'No EUR rate on or before 2026-01-15: those amounts are left out of the converted total.',
      },
    ]);
  });

  it('serve warnings from the cache and never a result computed under other rates', async () => {
    const again = await query(viewerA, { metrics: ['total_value'] });
    expect(again.cache).toBe('hit');
    expect(again.warnings).toHaveLength(1);
    await publishRates('0.90');
    const changed = await query(viewerA, { metrics: ['total_value'] });
    expect(changed.cache).toBe('miss');
    expect(Number(changed.rows[0]?.['total_value'])).toBeCloseTo(230, 6);
  });

  it('leave another tenant untouched', async () => {
    const other = await h
      .as(HOST_B, adminB)
      .post('/semantic/query')
      .send({ metrics: ['total_value'] });
    expect(other.status).toBe(400);
  });
});
