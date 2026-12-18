import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DB_MOVEMENTS_FILE,
  DEMO_CATEGORIES,
  DEMO_PARTIES,
  generateDemoFixtures,
  generateMovements,
  MOVEMENTS_FILE,
  PARTIES_FILE,
  REST_MOVEMENTS,
  seededRandom,
} from '../src';

const fixturesDir = resolve(import.meta.dirname, '../../../fixtures/demo');

describe('demo data generator', () => {
  it('is deterministic for a seed', () => {
    const a = generateMovements(REST_MOVEMENTS);
    const b = generateMovements(REST_MOVEMENTS);
    expect(a).toEqual(b);
    expect(generateMovements({ ...REST_MOVEMENTS, seed: 1 })).not.toEqual(a);
    const first = seededRandom(7);
    const second = seededRandom(7);
    expect([first(), first(), first()]).toEqual([second(), second(), second()]);
  });

  it('produces movements over the twelve months before the anchor, in the shared vocabulary', () => {
    const movements = generateMovements({
      count: 400,
      seed: 3,
      prefix: 'MV',
      anchor: '2026-12-18',
    });
    expect(movements).toHaveLength(400);
    expect(new Set(movements.map((m) => m.id)).size).toBe(400);
    expect(new Set(movements.map((m) => m.reference)).size).toBe(400);
    const identifiers = new Set(DEMO_PARTIES.map((p) => p.identifier));
    for (const m of movements) {
      expect(m.occurred_at >= '2025-12-18' && m.occurred_at <= '2026-12-18').toBe(true);
      expect(identifiers.has(m.counterparty)).toBe(true);
      expect(DEMO_CATEGORIES).toContain(m.category);
      expect(['GBP', 'EUR']).toContain(m.currency);
      expect(m.amount).toBeGreaterThanOrEqual(10);
    }
    expect(new Set(movements.map((m) => m.category)).size).toBe(DEMO_CATEGORIES.length);
    expect(new Set(movements.map((m) => m.currency)).size).toBe(2);
  });

  it('matches the committed fixtures (regenerate with pnpm --filter @tessera/demo-server generate)', async () => {
    const generated = generateDemoFixtures();
    const read = async (file: string): Promise<unknown> =>
      JSON.parse(await readFile(resolve(fixturesDir, file), 'utf8'));
    expect(await read(PARTIES_FILE)).toEqual(generated.parties);
    expect(await read(MOVEMENTS_FILE)).toEqual(generated.movements);
    expect(await read(DB_MOVEMENTS_FILE)).toEqual(generated.dbMovements);
    expect(generated.movements).toHaveLength(400);
    expect(generated.dbMovements).toHaveLength(300);
    expect(generated.parties).toHaveLength(8);
  });
});
