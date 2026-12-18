import type { AiUsageRow } from '@tessera/db';

/** Token and cost totals of a group of `ai_usage` rows. */
export interface UsageTotals {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Every token kind together: the measure the monthly limit counts (R3.6). */
  tokens: number;
  /** Sum over priced calls; null when no call of the group was priced (unknown, never zero). */
  costUsd: number | null;
  /** Calls whose model has no price, so their cost is unknown. */
  unpricedCalls: number;
}

export interface UsageGroup extends UsageTotals {
  key: string;
}

/** One call, as the usage page lists it. */
export interface UsageCallView {
  id: string;
  createdAt: string;
  purpose: string;
  provider: string;
  model: string;
  outcome: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  tokens: number;
  costUsd: number | null;
  durationMs: number;
  attempts: number;
  detail: string | null;
  runId: string | null;
}

export interface UsageSummary {
  totals: UsageTotals;
  byPurpose: UsageGroup[];
  byOutcome: UsageGroup[];
  /** Keyed `provider/model`. */
  byModel: UsageGroup[];
  recent: UsageCallView[];
}

/** Calls listed under "recent" on the usage page. */
export const RECENT_CALLS = 50;

/** A calendar month in UTC: `[from, to)`. */
export interface UsageMonth {
  month: string;
  from: Date;
  to: Date;
}

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** `YYYY-MM` to its UTC range; undefined means the month containing `now`; null when malformed. */
export function usageMonth(month: string | undefined, now: Date = new Date()): UsageMonth | null {
  let year: number;
  let index: number;
  if (month === undefined || month === '') {
    year = now.getUTCFullYear();
    index = now.getUTCMonth();
  } else {
    const m = MONTH.exec(month);
    if (!m) return null;
    year = Number(m[1]);
    index = Number(m[2]) - 1;
  }
  const from = new Date(Date.UTC(year, index, 1));
  const to = new Date(Date.UTC(year, index + 1, 1));
  return { month: `${year}-${String(index + 1).padStart(2, '0')}`, from, to };
}

function emptyTotals(): UsageTotals {
  return {
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    tokens: 0,
    costUsd: null,
    unpricedCalls: 0,
  };
}

function tokensOf(row: AiUsageRow): number {
  return row.inputTokens + row.outputTokens + row.cacheReadTokens + row.cacheWriteTokens;
}

function add(totals: UsageTotals, row: AiUsageRow): void {
  totals.calls += 1;
  totals.inputTokens += row.inputTokens;
  totals.outputTokens += row.outputTokens;
  totals.cacheReadTokens += row.cacheReadTokens;
  totals.cacheWriteTokens += row.cacheWriteTokens;
  totals.tokens += tokensOf(row);
  if (row.costUsd === null) totals.unpricedCalls += 1;
  else totals.costUsd = roundCost((totals.costUsd ?? 0) + row.costUsd);
}

/** Costs are stored with six decimals; sums keep that precision without float noise. */
function roundCost(n: number): number {
  return Math.round(n * 1_000_000) / 1_000_000;
}

function grouped(rows: readonly AiUsageRow[], keyOf: (row: AiUsageRow) => string): UsageGroup[] {
  const groups = new Map<string, UsageGroup>();
  for (const row of rows) {
    const key = keyOf(row);
    let group = groups.get(key);
    if (!group) {
      group = { key, ...emptyTotals() };
      groups.set(key, group);
    }
    add(group, row);
  }
  return [...groups.values()].sort((a, b) => b.tokens - a.tokens || a.key.localeCompare(b.key));
}

export function totalsOf(rows: readonly AiUsageRow[]): UsageTotals {
  const totals = emptyTotals();
  for (const row of rows) add(totals, row);
  return totals;
}

/** Totals, breakdowns and the newest calls of a set of rows (any order in, newest first out). */
export function summariseUsage(rows: readonly AiUsageRow[], recent = RECENT_CALLS): UsageSummary {
  const newest = [...rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  return {
    totals: totalsOf(rows),
    byPurpose: grouped(rows, (r) => r.purpose),
    byOutcome: grouped(rows, (r) => r.outcome),
    byModel: grouped(rows, (r) => `${r.provider}/${r.model}`),
    recent: newest.slice(0, recent).map((r) => ({
      id: r.id,
      createdAt: r.createdAt.toISOString(),
      purpose: r.purpose,
      provider: r.provider,
      model: r.model,
      outcome: r.outcome,
      inputTokens: r.inputTokens,
      outputTokens: r.outputTokens,
      cacheReadTokens: r.cacheReadTokens,
      cacheWriteTokens: r.cacheWriteTokens,
      tokens: tokensOf(r),
      costUsd: r.costUsd,
      durationMs: r.durationMs,
      attempts: r.attempts,
      detail: r.detail,
      runId: r.runId,
    })),
  };
}
