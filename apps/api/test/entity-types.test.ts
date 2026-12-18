import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HOST_A, HOST_B, startHarness, type Harness } from './harness';

let h: Harness;
let adminA: string;
let viewerA: string;
let adminB: string;

beforeAll(async () => {
  h = await startHarness();
  adminA = await h.signIn(HOST_A, 'admin@tenant-a.local');
  viewerA = await h.signIn(HOST_A, 'viewer@tenant-a.local');
  adminB = await h.signIn(HOST_B, 'admin@tenant-b.local');
});
afterAll(async () => {
  await h?.stop();
});

const thing = {
  key: 'thing',
  name: 'Thing',
  fields: [
    { key: 'code', name: 'Code', type: 'text', required: true },
    { key: 'seen_at', name: 'Seen', type: 'timestamp' },
    { key: 'amount', name: 'Amount', type: 'money', currency: 'GBP' },
  ],
  naturalKey: ['code'],
  timeField: 'seen_at',
};

describe('entity types (R1.15, R1.17)', () => {
  it('lists the four archetypes', async () => {
    const res = await h.as(HOST_A, viewerA).get('/entity-types/archetypes');
    expect(res.status).toBe(200);
    expect(res.body.map((a: { key: string }) => a.key).sort()).toEqual([
      'document',
      'item',
      'party',
      'transaction',
    ]);
  });

  it('a viewer may read but not create', async () => {
    expect((await h.as(HOST_A, viewerA).get('/entity-types')).status).toBe(200);
    const res = await h.as(HOST_A, viewerA).post('/entity-types').send(thing);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({
      error: 'forbidden',
      details: { permission: 'entity_types.manage' },
    });
  });

  it('creates from a full definition, rejects an invalid one with issues, and refuses duplicates', async () => {
    const created = await h.as(HOST_A, adminA).post('/entity-types').send(thing);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      key: 'thing',
      version: 1,
      definition: { timeField: 'seen_at' },
    });
    const invalid = await h
      .as(HOST_A, adminA)
      .post('/entity-types')
      .send({ ...thing, key: 'other', naturalKey: ['missing'] });
    expect(invalid.status).toBe(400);
    expect(invalid.body.details.issues[0]).toMatchObject({ path: 'naturalKey.0' });
    expect((await h.as(HOST_A, adminA).post('/entity-types').send(thing)).status).toBe(409);
  });

  it('creates from an archetype with overridable key and name', async () => {
    const res = await h
      .as(HOST_A, adminA)
      .post('/entity-types')
      .send({ archetype: 'party', key: 'counterpart', name: 'Counterpart' });
    expect(res.status).toBe(201);
    expect(res.body.definition).toMatchObject({
      key: 'counterpart',
      name: 'Counterpart',
      archetype: 'party',
      naturalKey: ['identifier'],
    });
    expect(res.body.definition.fields.map((f: { key: string }) => f.key)).toContain('email');
  });

  it('checks reference targets against the tenant and allows a self-reference', async () => {
    const dangling = await h
      .as(HOST_A, adminA)
      .post('/entity-types')
      .send({
        key: 'movement',
        name: 'Movement',
        fields: [
          { key: 'ref', name: 'Ref', type: 'text' },
          { key: 'who', name: 'Who', type: 'reference', referenceTo: 'nobody' },
        ],
        naturalKey: ['ref'],
      });
    expect(dangling.status).toBe(400);
    expect(dangling.body.details.issues[0].path).toBe('fields.1.referenceTo');
    const okRes = await h
      .as(HOST_A, adminA)
      .post('/entity-types')
      .send({
        key: 'movement',
        name: 'Movement',
        fields: [
          { key: 'ref', name: 'Ref', type: 'text' },
          { key: 'who', name: 'Who', type: 'reference', referenceTo: 'counterpart' },
          { key: 'parent', name: 'Parent', type: 'reference', referenceTo: 'movement' },
        ],
        naturalKey: ['ref'],
      });
    expect(okRes.status).toBe(201);
  });

  it('updates with optimistic concurrency and forbids changing the key', async () => {
    const edited = { ...thing, name: 'Thing (renamed)' };
    const stale = await h.as(HOST_A, adminA).put('/entity-types/thing?version=7').send(edited);
    expect(stale.status).toBe(409);
    const okRes = await h.as(HOST_A, adminA).put('/entity-types/thing?version=1').send(edited);
    expect(okRes.status).toBe(200);
    expect(okRes.body).toMatchObject({ version: 2, definition: { name: 'Thing (renamed)' } });
    const renamed = await h
      .as(HOST_A, adminA)
      .put('/entity-types/thing?version=2')
      .send({ ...edited, key: 'thing2' });
    expect(renamed.status).toBe(400);
  });

  it('is isolated per tenant and the same key can exist in both', async () => {
    expect((await h.as(HOST_B, adminB).get('/entity-types/thing')).status).toBe(404);
    expect((await h.as(HOST_B, adminB).get('/entity-types')).body).toEqual([]);
    expect((await h.as(HOST_B, adminB).post('/entity-types').send(thing)).status).toBe(201);
    const a = await h.as(HOST_A, adminA).get('/entity-types/thing');
    expect(a.body.definition.name).toBe('Thing (renamed)');
  });

  it('archiving hides the type from the list and writes audit and outbox rows', async () => {
    expect((await h.as(HOST_A, adminA).delete('/entity-types/movement')).status).toBe(200);
    const keys = (await h.as(HOST_A, adminA).get('/entity-types')).body.map(
      (e: { key: string }) => e.key,
    );
    expect(keys).toEqual(['counterpart', 'thing']);
    const audit = await h.tdb.admin<
      { action: string }[]
    >`SELECT action FROM audit_log WHERE action LIKE 'entity_types.%' ORDER BY at`;
    expect(audit.map((a) => a.action)).toEqual([
      'entity_types.create',
      'entity_types.create',
      'entity_types.create',
      'entity_types.update',
      'entity_types.create',
      'entity_types.archive',
    ]);
    const events = await h.tdb.admin<
      { n: number }[]
    >`SELECT count(*)::int AS n FROM event_outbox WHERE type = 'entity_types.changed'`;
    expect(events[0]?.n).toBe(6);
  });
});
