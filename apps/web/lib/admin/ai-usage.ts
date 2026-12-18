/**
 * Pure helpers behind the AI usage page (Spec 03, R3.25): the API's view types and the formatting
 * of tokens, cost, the limit meter and labels. Nothing here fetches or touches React.
 */

export interface UsageTotals {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  tokens: number;
  costUsd: number | null;
  unpricedCalls: number;
}

export interface UsageGroup extends UsageTotals {
  key: string;
}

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

export interface UsageLimitView {
  tokens: number;
  source: 'tenant' | 'platform';
}

/** `GET /ai/usage`. */
export interface TenantAiUsageView {
  month: string;
  from: string;
  to: string;
  current: boolean;
  limit: UsageLimitView;
  gateway: { provider: string; model: string };
  totals: UsageTotals;
  byPurpose: UsageGroup[];
  byOutcome: UsageGroup[];
  byModel: UsageGroup[];
  recent: UsageCallView[];
}

export interface TenantUsageLine extends UsageTotals {
  tenantId: string;
  slug: string;
  name: string;
  limit: UsageLimitView;
  byPurpose: UsageGroup[];
}

/** `GET /platform/ai-usage`. */
export interface PlatformAiUsageView {
  month: string;
  from: string;
  to: string;
  current: boolean;
  totals: UsageTotals;
  tenants: TenantUsageLine[];
}

const NUMBER = new Intl.NumberFormat('en-GB');

/** `1234567` → `1,234,567`. */
export function formatTokens(tokens: number): string {
  return NUMBER.format(tokens);
}

/**
 * Cost in US dollars: four decimals below a dollar, two above. Null (no call was priced) is
 * "unknown", never zero; calls without a price are named beside a partial sum.
 */
export function formatCost(costUsd: number | null, unpricedCalls = 0): string {
  if (costUsd === null) return 'unknown';
  const digits = Math.abs(costUsd) < 1 ? 4 : 2;
  const amount = `$${costUsd.toFixed(digits)}`;
  if (unpricedCalls <= 0) return amount;
  return `${amount} + unknown for ${unpricedCalls} unpriced ${unpricedCalls === 1 ? 'call' : 'calls'}`;
}

export interface UsageMeter {
  /** 0 to 1 for the meter element. */
  ratio: number;
  /** Rounded percentage of the limit used, possibly above 100. */
  percent: number;
  level: 'ok' | 'warning' | 'over';
  text: string;
}

/** Month-to-date tokens against the limit: warning from 80 %, over at the limit (R3.6). */
export function usageMeter(used: number, limit: number): UsageMeter {
  const ratio = limit <= 0 ? 1 : used / limit;
  const percent = limit <= 0 ? 100 : Math.round(ratio * 1000) / 10;
  const level = used >= limit ? 'over' : ratio >= 0.8 ? 'warning' : 'ok';
  return {
    ratio: Math.min(1, Math.max(0, ratio)),
    percent,
    level,
    text: `${formatTokens(used)} of ${formatTokens(limit)} tokens (${percent}%)`,
  };
}

const PURPOSES: Readonly<Record<string, string>> = {
  extract_records: 'Record extraction',
  generate_config: 'Configuration generation',
  suggest_mapping: 'Mapping suggestion',
};

const OUTCOMES: Readonly<Record<string, string>> = {
  ok: 'Succeeded',
  invalid_output: 'Invalid output',
  refused: 'Refused by the model',
  limit_exceeded: 'Monthly limit reached',
  error: 'Provider error',
};

export function purposeLabel(purpose: string): string {
  return PURPOSES[purpose] ?? purpose;
}

export function outcomeLabel(outcome: string): string {
  return OUTCOMES[outcome] ?? outcome;
}

/** `850` → `850 ms`, `12_400` → `12.4 s`. */
export function formatDuration(ms: number): string {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

const MONTH = /^(\d{4})-(\d{2})$/;

/** `2026-12` → `December 2026`. */
export function monthLabel(month: string): string {
  const m = MONTH.exec(month);
  if (!m) return month;
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1));
  return date.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** The month `delta` months from `month` (`2026-12`, 1 → `2027-01`). */
export function shiftMonth(month: string, delta: number): string {
  const m = MONTH.exec(month);
  if (!m) return month;
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1 + delta, 1));
  return date.toISOString().slice(0, 7);
}

/** A valid `YYYY-MM` from a search parameter, else undefined (the API's current month). */
export function monthParam(value: string | string[] | undefined): string | undefined {
  const v = Array.isArray(value) ? value[0] : value;
  return typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v) ? v : undefined;
}
