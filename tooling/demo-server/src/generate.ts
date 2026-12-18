/**
 * Deterministic generator behind `fixtures/demo/*.json` and the `demo_source` stand-in rows
 * (Spec 02, R2.20). A seeded PRNG makes every run produce the same files, so the fixtures can be
 * regenerated and diffed. Vocabulary is generic: parties, movements, regions, categories.
 */

export interface DemoParty {
  identifier: string;
  name: string;
  region: string;
}

export interface DemoMovement {
  id: number;
  reference: string;
  /** ISO calendar date. */
  occurred_at: string;
  amount: number;
  currency: 'GBP' | 'EUR';
  /** A party identifier. */
  counterparty: string;
  category: string;
  quantity: number;
}

export const DEMO_REGIONS = ['north', 'south', 'east', 'west'] as const;

/** The same five categories as `fixtures/transactions-500.csv`, so every source shares one vocabulary. */
export const DEMO_CATEGORIES = ['rent', 'services', 'supplies', 'travel', 'utilities'] as const;

/** The six parties of `fixtures/parties.csv` plus two that only the live sources know. */
export const DEMO_PARTIES: readonly DemoParty[] = [
  { identifier: 'Alpha Ltd', name: 'Alpha Ltd', region: 'north' },
  { identifier: 'Beta GmbH', name: 'Beta GmbH', region: 'east' },
  { identifier: 'Gamma SA', name: 'Gamma SA', region: 'south' },
  { identifier: 'Delta Inc', name: 'Delta Inc', region: 'west' },
  { identifier: 'Epsilon BV', name: 'Epsilon BV', region: 'east' },
  { identifier: 'Zeta AB', name: 'Zeta AB', region: 'north' },
  { identifier: 'Eta Oy', name: 'Eta Oy', region: 'north' },
  { identifier: 'Theta SpA', name: 'Theta SpA', region: 'south' },
];

/** The date the committed fixtures were generated against; movements fall in the year before it. */
export const DEMO_ANCHOR_DATE = '2026-12-18';

/** Small, fast, seedable PRNG (mulberry32); returns numbers in [0, 1). */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface MovementOptions {
  count: number;
  seed: number;
  /** Reference prefix, for example `MV` gives `MV-000001`. */
  prefix: string;
  /** Movements are spread over the `months` before this ISO date. */
  anchor?: string;
  months?: number;
  /** First id; ids are consecutive from here. */
  startId?: number;
  parties?: readonly DemoParty[];
}

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function pick<T>(random: () => number, values: readonly T[]): T {
  const value = values[Math.floor(random() * values.length)];
  if (value === undefined) throw new Error('pick from an empty list');
  return value;
}

export function generateMovements(options: MovementOptions): DemoMovement[] {
  const random = seededRandom(options.seed);
  const parties = options.parties ?? DEMO_PARTIES;
  const anchor = new Date(`${options.anchor ?? DEMO_ANCHOR_DATE}T00:00:00Z`);
  const months = options.months ?? 12;
  const startId = options.startId ?? 1;
  const spanDays = Math.round(months * 30.44);
  const movements: DemoMovement[] = [];
  for (let i = 0; i < options.count; i++) {
    const id = startId + i;
    const daysBack = Math.floor(random() * spanDays);
    const at = new Date(anchor);
    at.setUTCDate(at.getUTCDate() - daysBack);
    // Log-uniform amounts between 10 and 10 000 so the distribution has a long tail.
    const amount = Math.round(Math.exp(Math.log(10) + random() * Math.log(1000)) * 100) / 100;
    movements.push({
      id,
      reference: `${options.prefix}-${String(id).padStart(6, '0')}`,
      occurred_at: isoDate(at),
      amount,
      currency: random() < 0.75 ? 'GBP' : 'EUR',
      counterparty: pick(random, parties).identifier,
      category: pick(random, DEMO_CATEGORIES),
      quantity: 1 + Math.floor(random() * 20),
    });
  }
  // Oldest first, like an export from the source system would be.
  return movements.sort((a, b) => a.occurred_at.localeCompare(b.occurred_at) || a.id - b.id);
}

export interface DemoFixtures {
  parties: DemoParty[];
  /** Served by the REST stand-in (`GET /api/movements`). */
  movements: DemoMovement[];
  /** Loaded into `demo_source.movements` by the demo seed. */
  dbMovements: DemoMovement[];
}

export const REST_MOVEMENTS = { count: 400, seed: 20261218, prefix: 'MV' } as const;
export const DB_MOVEMENTS = { count: 300, seed: 20261219, prefix: 'DB' } as const;

/** Everything `fixtures/demo/` holds, from one call so the files and the seed cannot drift apart. */
export function generateDemoFixtures(): DemoFixtures {
  return {
    parties: [...DEMO_PARTIES],
    movements: generateMovements(REST_MOVEMENTS),
    dbMovements: generateMovements(DB_MOVEMENTS),
  };
}
