import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DEMO_PARTIES,
  DemoApiState,
  generateMovements,
  startDemoServer,
  type DemoMovement,
  type DemoServer,
  type MovementsPage,
} from '../src';

const movements = generateMovements({ count: 120, seed: 11, prefix: 'MV' });

async function getJson<T>(url: string): Promise<{ status: number; body: T }> {
  const res = await fetch(url);
  return { status: res.status, body: (await res.json()) as T };
}

describe('demo server', () => {
  let plain: DemoServer;
  let mutating: DemoServer;

  beforeAll(async () => {
    plain = await startDemoServer({ port: 0, parties: DEMO_PARTIES, movements });
    mutating = await startDemoServer({
      port: 0,
      parties: DEMO_PARTIES,
      movements,
      mutate: true,
      mutateBy: 2,
      now: () => new Date('2026-12-18T12:00:00Z'),
    });
  });
  afterAll(async () => {
    await Promise.all([plain?.close(), mutating?.close()]);
  });

  it('answers the health probe and serves the parties', async () => {
    expect((await getJson(`${plain.url}/healthz`)).status).toBe(200);
    const parties = await getJson<unknown[]>(`${plain.url}/api/parties`);
    expect(parties.status).toBe(200);
    expect(parties.body).toEqual(DEMO_PARTIES);
  });

  it('paginates movements by page number and says where the next page is', async () => {
    const first = await getJson<MovementsPage>(`${plain.url}/api/movements?page=1&size=50`);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ page: 1, size: 50, total: 120, nextPage: 2 });
    expect(first.body.items).toEqual(movements.slice(0, 50));
    const last = await getJson<MovementsPage>(`${plain.url}/api/movements?page=3&size=50`);
    expect(last.body).toMatchObject({ page: 3, total: 120, nextPage: null });
    expect(last.body.items).toHaveLength(20);
    const beyond = await getJson<MovementsPage>(`${plain.url}/api/movements?page=9&size=50`);
    expect(beyond.body.items).toEqual([]);
    expect(beyond.body.nextPage).toBeNull();
    const defaults = await getJson<MovementsPage>(`${plain.url}/api/movements`);
    expect(defaults.body).toMatchObject({ page: 1, size: 50 });
  });

  it('refuses malformed paging and unknown routes', async () => {
    expect((await getJson(`${plain.url}/api/movements?page=0`)).status).toBe(400);
    expect((await getJson(`${plain.url}/api/movements?size=9999`)).status).toBe(400);
    expect((await getJson(`${plain.url}/api/movements?page=abc`)).status).toBe(400);
    expect((await getJson(`${plain.url}/api/other`)).status).toBe(404);
    expect((await fetch(`${plain.url}/api/parties`, { method: 'POST' })).status).toBe(405);
  });

  it('without --mutate the data never changes', async () => {
    await getJson(`${plain.url}/api/movements?page=1`);
    const again = await getJson<MovementsPage>(`${plain.url}/api/movements?page=1`);
    expect(again.body.total).toBe(120);
  });

  it('appends from firstAppendedId when it is above the fixtures, so a restart repeats no ids', async () => {
    const state = new DemoApiState({
      parties: DEMO_PARTIES,
      movements,
      mutate: true,
      mutateBy: 2,
      firstAppendedId: 5000,
      now: () => new Date('2026-12-18T12:00:00Z'),
    });
    expect(
      state
        .appendMovements()
        .map((m) => m.id)
        .sort(),
    ).toEqual([5000, 5001]);
    expect(
      state
        .appendMovements()
        .map((m) => m.id)
        .sort(),
    ).toEqual([5002, 5003]);
  });

  it('with --mutate every first-page request appends movements with fresh ids dated today', async () => {
    const first = await getJson<MovementsPage>(`${mutating.url}/api/movements?page=1&size=500`);
    expect(first.body.total).toBe(122);
    const fresh = first.body.items.slice(-2);
    expect(fresh.map((m: DemoMovement) => m.id)).toEqual([121, 122]);
    expect(fresh.map((m: DemoMovement) => m.reference)).toEqual(['MV-000121', 'MV-000122']);
    for (const m of fresh) expect(m.occurred_at).toBe('2026-12-18');
    // Other pages do not mutate, so a paginated fetch sees one consistent total.
    const second = await getJson<MovementsPage>(`${mutating.url}/api/movements?page=2&size=50`);
    expect(second.body.total).toBe(122);
    const next = await getJson<MovementsPage>(`${mutating.url}/api/movements?page=1&size=500`);
    expect(next.body.total).toBe(124);
    expect(new Set(next.body.items.map((m) => m.id)).size).toBe(124);
  });
});
