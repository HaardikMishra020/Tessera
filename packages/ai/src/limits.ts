import { InvariantError } from '@tessera/core';

/** Platform default monthly allowance per tenant (Spec 03 open question, adopted 2026-12-18). */
export const DEFAULT_MONTHLY_TOKENS = 2_000_000;

/** `AI_DEFAULT_MONTHLY_TOKENS`, or the built-in default. A malformed value fails startup. */
export function defaultMonthlyTokensFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env['AI_DEFAULT_MONTHLY_TOKENS']?.trim();
  if (!raw) return DEFAULT_MONTHLY_TOKENS;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0)
    throw new InvariantError('AI_DEFAULT_MONTHLY_TOKENS must be a non-negative whole number');
  return n;
}

/**
 * The tenant's limit wins over the platform default (R3.6). The call is refused once month-to-date
 * usage has reached the limit, so a limit of 0 switches AI off for the tenant.
 */
export function limitFor(tenantLimit: number | null, platformDefault: number): number {
  return tenantLimit ?? platformDefault;
}

export function isOverLimit(usedTokens: number, limit: number): boolean {
  return usedTokens >= limit;
}
