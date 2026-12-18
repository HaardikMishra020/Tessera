/**
 * The invented figures behind the demo statements (Spec 03): `scripts/make-demo-pdfs.ts` draws
 * them into PDFs and `scripts/ai-fixtures.ts` writes the fake AI provider's recorded extractions
 * from the same rows, so the two can never disagree.
 */

const COUNTERPARTIES = [
  'Alpha Ltd',
  'Beta GmbH',
  'Gamma SA',
  'Delta Inc',
  'Epsilon BV',
  'Zeta AB',
] as const;
const CATEGORIES = ['rent', 'services', 'supplies', 'travel', 'utilities'] as const;

export interface Movement {
  date: string;
  reference: string;
  counterparty: string;
  category: string;
  amount: number;
  currency: 'GBP' | 'EUR';
}

/** mulberry32: small, seeded and good enough for invented figures. */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function movements(
  seed: number,
  month: string,
  count: number,
  firstRef: number,
  currency: 'GBP' | 'EUR',
): Movement[] {
  const random = prng(seed);
  const days = Array.from({ length: count }, () => 1 + Math.floor(random() * 28)).sort(
    (a, b) => a - b,
  );
  return days.map((day, i) => ({
    date: `${month}-${String(day).padStart(2, '0')}`,
    reference: `ST-${firstRef + i}`,
    counterparty: COUNTERPARTIES[Math.floor(random() * COUNTERPARTIES.length)] ?? 'Alpha Ltd',
    category: CATEGORIES[Math.floor(random() * CATEGORIES.length)] ?? 'services',
    amount: Math.round((20 + random() * 4980) * 100) / 100,
    currency,
  }));
}

export const money = (n: number): string =>
  n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** One demo statement: its file, its rows and how the rows split over pages. */
export interface DemoStatement {
  file: string;
  period: string;
  openingDate: string;
  closingDate: string;
  opening: number;
  rows: Movement[];
  rowsPerPage: number[];
  /** A raster image with no text layer. */
  scanned: boolean;
  /** Indexes of rows whose amount sits under a smudge (scanned statement only). */
  smudgedRows: number[];
}

export const DEMO_STATEMENTS: readonly DemoStatement[] = [
  {
    file: 'statement-2026-11.pdf',
    period: '1 to 30 November 2026',
    openingDate: '2026-11-01',
    closingDate: '2026-11-30',
    opening: 12_500,
    rows: movements(11, '2026-11', 8, 1101, 'GBP'),
    rowsPerPage: [8],
    scanned: false,
    smudgedRows: [],
  },
  {
    file: 'statement-2026-10.pdf',
    period: '1 to 31 October 2026',
    openingDate: '2026-10-01',
    closingDate: '2026-10-31',
    opening: 48_200,
    rows: movements(10, '2026-10', 40, 1001, 'EUR'),
    rowsPerPage: [34, 6],
    scanned: false,
    smudgedRows: [],
  },
  {
    file: 'statement-2026-09-scanned.pdf',
    period: '1 to 30 September 2026',
    openingDate: '2026-09-01',
    closingDate: '2026-09-30',
    opening: 9_850,
    rows: movements(9, '2026-09', 6, 901, 'GBP'),
    rowsPerPage: [6],
    scanned: true,
    smudgedRows: [3],
  },
];
