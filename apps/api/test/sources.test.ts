import { randomBytes } from 'node:crypto';
import {
  ConnectorRegistry,
  type ConnectorDefinition,
  type FetchPage,
} from '@tessera/connector-sdk';
import { MASKED, SecretBox } from '@tessera/core';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryJobQueue } from '../src/queue/job-queue';
import { HOST_A, HOST_B, startHarness, type Harness } from './harness';

const fakeConfigSchema = z.object({
  url: z.url(),
  token: z.string().min(1),
  pageSize: z.number().int().min(1).max(100).default(10),
});
type FakeConfig = z.infer<typeof fakeConfigSchema>;

/** A connector that never leaves the process: good when its token is `good-token`. */
const fake: ConnectorDefinition<FakeConfig> = {
  key: 'fake_api',
  name: 'Fake API',
  description: 'An in-process stand-in for tests',
  configSchema: fakeConfigSchema,
  secretFields: ['token'],
  test: async (config) => ({
    ok: config.token === 'good-token',
    message: config.token === 'good-token' ? 'Reachable' : 'The token was refused',
  }),
  fetch: async function* (): AsyncIterable<FetchPage> {
    yield { records: [], checkpoint: null, done: true };
  },
};

let h: Harness;
let adminA: string;
let viewerA: string;
let adminB: string;
let sourceId: string;
const queue = new MemoryJobQueue();
const secretBox = SecretBox.fromKey(randomBytes(32));

const validBody = {
  name: 'Fake feed',
  connector: 'fake_api',
  config: { url: 'https://feed.test/items', token: 'good-token' },
};

async function storedToken(id: string): Promise<string> {
  const [row] = await h.tdb.admin<{ token: string }[]>`
    SELECT config->>'token' AS token FROM data_sources WHERE id = ${id}`;
  return row?.token ?? '';
}

beforeAll(async () => {
  const connectors = new ConnectorRegistry();
  connectors.register(fake);
  h = await startHarness({ queue, connectors, secretBox });
  adminA = await h.signIn(HOST_A, 'admin@tenant-a.local');
  viewerA = await h.signIn(HOST_A, 'viewer@tenant-a.local');
  adminB = await h.signIn(HOST_B, 'admin@tenant-b.local');
});
afterAll(async () => {
  await h?.stop();
});

describe('GET /connectors', () => {
  it('lists registered connectors with their JSON Schema and secret fields', async () => {
    const res = await h.as(HOST_A, adminA).get('/connectors');
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0]).toMatchObject({
      key: 'fake_api',
      name: 'Fake API',
      secretFields: ['token'],
    });
    expect(res.body[0].configJsonSchema.properties.url).toMatchObject({ type: 'string' });
    expect(res.body[0].configJsonSchema.required).toEqual(['url', 'token']);
    expect((await h.as(HOST_A, viewerA).get('/connectors')).status).toBe(403);
  });
});

describe('data sources (R2.5, R2.6)', () => {
  it('refuses an unknown connector and a configuration the connector rejects', async () => {
    const unknown = await h
      .as(HOST_A, adminA)
      .post('/sources')
      .send({ ...validBody, connector: 'nope' });
    expect(unknown.status).toBe(400);
    expect(unknown.body.details.issues[0].path).toBe('connector');
    const invalid = await h
      .as(HOST_A, adminA)
      .post('/sources')
      .send({ ...validBody, config: { url: 'not a url', token: '' } });
    expect(invalid.status).toBe(400);
    expect(invalid.body.message).toMatch(/fake_api/);
    expect(invalid.body.details.issues.map((i: { path: string }) => i.path).sort()).toEqual([
      'config.token',
      'config.url',
    ]);
    expect((await h.as(HOST_A, viewerA).post('/sources').send(validBody)).status).toBe(403);
  });

  it('creates a source with the secret encrypted at rest and masked in the response', async () => {
    const res = await h.as(HOST_A, adminA).post('/sources').send(validBody);
    expect(res.status).toBe(201);
    sourceId = res.body.id;
    expect(res.body).toMatchObject({
      name: 'Fake feed',
      connector: 'fake_api',
      stream: 'default',
      status: 'active',
      health: 'unknown',
      checkpoint: null,
      lastRunAt: null,
      schedule: { kind: 'manual', paused: false },
      config: { url: 'https://feed.test/items', token: MASKED, pageSize: 10 },
    });
    expect(JSON.stringify(res.body)).not.toContain('good-token');
    const stored = await storedToken(sourceId);
    expect(stored).toMatch(/^enc:v1:/);
    expect(secretBox.decrypt(stored)).toBe('good-token');
    const audit = await h.tdb.admin<{ after: { config: { token: string } } }[]>`
      SELECT after FROM audit_log WHERE action = 'sources.create' AND target_id = ${sourceId}`;
    expect(audit[0]?.after.config.token).toBe(MASKED);
  });

  it('reads back masked, and only inside the owning tenant', async () => {
    const one = await h.as(HOST_A, adminA).get(`/sources/${sourceId}`);
    expect(one.status).toBe(200);
    expect(one.body.config.token).toBe(MASKED);
    const list = await h.as(HOST_A, adminA).get('/sources');
    expect(list.body.map((s: { id: string }) => s.id)).toContain(sourceId);
    expect((await h.as(HOST_B, adminB).get(`/sources/${sourceId}`)).status).toBe(404);
    expect((await h.as(HOST_B, adminB).get('/sources')).body).toEqual([]);
    expect((await h.as(HOST_B, adminB).delete(`/sources/${sourceId}`)).status).toBe(404);
  });

  it('keeps the stored secret when the mask is sent back and replaces it when a new value is sent', async () => {
    const before = await storedToken(sourceId);
    const kept = await h
      .as(HOST_A, adminA)
      .put(`/sources/${sourceId}`)
      .send({ name: 'Renamed feed', config: { url: 'https://feed.test/v2', token: MASKED } });
    expect(kept.status).toBe(200);
    expect(kept.body).toMatchObject({
      name: 'Renamed feed',
      config: { url: 'https://feed.test/v2', token: MASKED },
    });
    expect(await storedToken(sourceId)).toBe(before);
    const replaced = await h
      .as(HOST_A, adminA)
      .put(`/sources/${sourceId}`)
      .send({ name: 'Renamed feed', config: { url: 'https://feed.test/v2', token: 'bad-token' } });
    expect(replaced.status).toBe(200);
    const after = await storedToken(sourceId);
    expect(after).not.toBe(before);
    expect(secretBox.decrypt(after)).toBe('bad-token');
    const invalid = await h
      .as(HOST_A, adminA)
      .put(`/sources/${sourceId}`)
      .send({
        name: 'Renamed feed',
        config: { url: 'https://feed.test/v2', token: MASKED, pageSize: 0 },
      });
    expect(invalid.status).toBe(400);
    expect(invalid.body.details.issues[0].path).toBe('config.pageSize');
    const nameOnly = await h.as(HOST_A, adminA).put(`/sources/${sourceId}`).send({ name: 'Feed' });
    expect(nameOnly.status).toBe(200);
    expect(await storedToken(sourceId)).toBe(after);
  });

  it('tests an unsaved configuration and a saved source with its decrypted secret', async () => {
    const unsaved = await h
      .as(HOST_A, adminA)
      .post('/sources/test')
      .send({ connector: 'fake_api', config: validBody.config });
    expect(unsaved.status).toBe(201);
    expect(unsaved.body).toEqual({ ok: true, message: 'Reachable' });
    // The stored token is now `bad-token`, which the fake refuses.
    const saved = await h.as(HOST_A, adminA).post('/sources/test').send({ sourceId });
    expect(saved.body).toEqual({ ok: false, message: 'The token was refused' });
    const invalid = await h
      .as(HOST_A, adminA)
      .post('/sources/test')
      .send({ connector: 'fake_api', config: { url: 'x' } });
    expect(invalid.status).toBe(400);
    expect((await h.as(HOST_B, adminB).post('/sources/test').send({ sourceId })).status).toBe(404);
  });
});

describe('schedule (R2.7)', () => {
  it('validates and stores the schedule and announces the change', async () => {
    const bad = await h
      .as(HOST_A, adminA)
      .put(`/sources/${sourceId}/schedule`)
      .send({ kind: 'interval', everyMinutes: 2 });
    expect(bad.status).toBe(400);
    expect(bad.body.details.issues[0].path).toBe('everyMinutes');
    const badZone = await h
      .as(HOST_A, adminA)
      .put(`/sources/${sourceId}/schedule`)
      .send({ kind: 'cron', expression: '0 6 * * *', timezone: 'Nowhere/Here' });
    expect(badZone.status).toBe(400);
    const ok = await h
      .as(HOST_A, adminA)
      .put(`/sources/${sourceId}/schedule`)
      .send({ kind: 'interval', everyMinutes: 15, timezone: 'Europe/London' });
    expect(ok.status).toBe(200);
    expect(ok.body.schedule).toEqual({
      kind: 'interval',
      everyMinutes: 15,
      timezone: 'Europe/London',
      paused: false,
    });
    const events = await h.tdb.admin<{ payload: { change: string; schedule: unknown } }[]>`
      SELECT payload FROM event_outbox WHERE type = 'sources.changed' AND payload->>'sourceId' = ${sourceId}
      ORDER BY occurred_at`;
    expect(events.map((e) => e.payload.change)).toEqual([
      'created',
      'updated',
      'updated',
      'updated',
      'schedule',
    ]);
    expect(events.at(-1)?.payload.schedule).toMatchObject({ kind: 'interval', everyMinutes: 15 });
    const audit = await h.tdb.admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM audit_log WHERE action = 'sources.schedule' AND target_id = ${sourceId}`;
    expect(audit[0]?.n).toBe(1);
  });
});

describe('runs (R2.8, R2.9)', () => {
  it('creates a manual run, enqueues connector.run and refuses a second run while one is running', async () => {
    const res = await h.as(HOST_A, adminA).post(`/sources/${sourceId}/run`);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ sourceId, status: 'running', trigger: 'manual' });
    const job = queue.jobs.find((j) => j.name === 'connector.run');
    expect(job?.payload).toEqual({
      tenantId: expect.any(String),
      sourceId,
      runId: res.body.runId,
      trigger: 'manual',
    });
    expect(job?.jobId).toBe(`connector.run:${res.body.runId}`);
    const again = await h.as(HOST_A, adminA).post(`/sources/${sourceId}/run`);
    expect(again.status).toBe(409);
    expect(again.body.details.runId).toBe(res.body.runId);
    const runs = await h.as(HOST_A, adminA).get(`/sources/${sourceId}/runs`);
    expect(runs.status).toBe(200);
    expect(runs.body).toHaveLength(1);
    expect(runs.body[0]).toMatchObject({
      id: res.body.runId,
      trigger: 'manual',
      status: 'running',
    });
    const requested = await h.tdb.admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM event_outbox WHERE type = 'sources.run_requested' AND payload->>'runId' = ${res.body.runId}`;
    expect(requested[0]?.n).toBe(1);
    await h.tdb
      .admin`UPDATE connector_runs SET status = 'succeeded', finished_at = now() WHERE id = ${res.body.runId}`;
    expect((await h.as(HOST_A, adminA).post(`/sources/${sourceId}/run`)).status).toBe(201);
    expect((await h.as(HOST_B, adminB).post(`/sources/${sourceId}/run`)).status).toBe(404);
    expect((await h.as(HOST_A, viewerA).post(`/sources/${sourceId}/run`)).status).toBe(403);
  });
});

describe('parser per source (R2.10)', () => {
  const mapping = {
    kind: 'mapping',
    entityType: 'movement',
    columns: [
      { source: 'ref', target: 'reference' },
      { source: 'amount', target: 'amount', transforms: [{ op: 'parse_number' }] },
    ],
    locale: { decimal: '.', dateFormat: 'yyyy-MM-dd', timezone: 'UTC', currency: 'GBP' },
  };

  beforeAll(async () => {
    const type = {
      key: 'movement',
      name: 'Movement',
      fields: [
        { key: 'reference', name: 'Ref', type: 'text', required: true },
        { key: 'amount', name: 'Amount', type: 'money' },
      ],
      naturalKey: ['reference'],
    };
    expect((await h.as(HOST_A, adminA).post('/entity-types').send(type)).status).toBe(201);
  });

  it('has no parser until one is saved, then saves against the entity type the mapping names', async () => {
    expect((await h.as(HOST_A, adminA).get(`/sources/${sourceId}/parser`)).body).toEqual({
      parser: null,
    });
    const unknownType = await h
      .as(HOST_A, adminA)
      .put(`/sources/${sourceId}/parser`)
      .send({ ...mapping, entityType: 'nothing' });
    expect(unknownType.status).toBe(400);
    expect(unknownType.body.details.issues[0].path).toBe('entityType');
    const badTarget = await h
      .as(HOST_A, adminA)
      .put(`/sources/${sourceId}/parser`)
      .send({ ...mapping, columns: [{ source: 'ref', target: 'nope' }] });
    expect(badTarget.status).toBe(400);
    const saved = await h.as(HOST_A, adminA).put(`/sources/${sourceId}/parser`).send(mapping);
    expect(saved.status).toBe(200);
    expect(saved.body.parser).toMatchObject({ kind: 'mapping', version: 1 });
    // The latest run of this source fetched nothing, so the preview is empty.
    expect(saved.body.preview).toMatchObject({
      runId: expect.any(String),
      rows: [],
      summary: { previewed: 0 },
    });
    const got = await h.as(HOST_A, adminA).get(`/sources/${sourceId}/parser`);
    expect(got.body.parser.version).toBe(1);
    expect(got.body.parser.definition.entityType).toBe('movement');
    expect((await h.as(HOST_B, adminB).get(`/sources/${sourceId}/parser`)).status).toBe(404);
  });

  it('previews without saving and replays a run of the source through the current parser', async () => {
    const preview = await h
      .as(HOST_A, adminA)
      .post(`/sources/${sourceId}/parser/preview`)
      .send(mapping);
    expect(preview.status).toBe(201);
    expect(preview.body.summary).toEqual({ previewed: 0, wouldCreate: 0, wouldReject: 0 });
    const runs = await h.as(HOST_A, adminA).get(`/sources/${sourceId}/runs`);
    const runId = runs.body[0].id as string;
    const replay = await h.as(HOST_A, adminA).post(`/sources/${sourceId}/runs/${runId}/replay`);
    expect(replay.status).toBe(201);
    expect(replay.body.parserVersion).toBe(1);
    expect(
      queue.jobs.some(
        (j) =>
          j.name === 'records.replay' &&
          (j.payload as { sourceRunId: string }).sourceRunId === runId,
      ),
    ).toBe(true);
    // A run id of another source is not found under this source.
    expect(
      (
        await h
          .as(HOST_A, adminA)
          .post(`/sources/00000000-0000-4000-8000-000000000000/runs/${runId}/replay`)
      ).status,
    ).toBe(404);
  });
});

describe('DELETE /sources/:id', () => {
  it('removes the source with its runs and announces it', async () => {
    const res = await h.as(HOST_A, adminA).delete(`/sources/${sourceId}`);
    expect(res.status).toBe(200);
    expect((await h.as(HOST_A, adminA).get(`/sources/${sourceId}`)).status).toBe(404);
    const runs = await h.tdb.admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM connector_runs WHERE source_id = ${sourceId}`;
    expect(runs[0]?.n).toBe(0);
    const events = await h.tdb.admin<{ payload: { change: string } }[]>`
      SELECT payload FROM event_outbox WHERE type = 'sources.changed' AND payload->>'sourceId' = ${sourceId}
      ORDER BY occurred_at DESC LIMIT 1`;
    expect(events[0]?.payload.change).toBe('deleted');
  });
});
