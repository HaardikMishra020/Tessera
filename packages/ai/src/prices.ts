import { InvariantError, type AiProviderName } from '@tessera/core';

/** USD per million tokens. Cache prices default to the input price when a table omits them. */
export interface ModelPrice {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
}

/** Keyed `<provider>/<model>`, for example `anthropic/claude-opus-5-5` or `groq/openai/gpt-oss-120b`. */
export type PriceTable = Readonly<Record<string, ModelPrice>>;

/**
 * Built-in prices (Spec 03 section 5.1). Groq prices are deliberately absent: they are supplied
 * through `AI_PRICES` by whoever runs Groq, and until then cost is recorded as unknown (null).
 */
export const DEFAULT_PRICES: PriceTable = Object.freeze({
  'anthropic/claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
});

/**
 * The price table from `AI_PRICES` (a JSON object in the shape of `PriceTable`) merged over the
 * built-in defaults. A malformed value fails startup rather than silently costing calls at zero.
 */
export function priceTableFromEnv(env: NodeJS.ProcessEnv = process.env): PriceTable {
  const raw = env['AI_PRICES']?.trim();
  if (!raw) return DEFAULT_PRICES;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new InvariantError('AI_PRICES must be a JSON object keyed "<provider>/<model>"');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new InvariantError('AI_PRICES must be a JSON object keyed "<provider>/<model>"');
  const table: Record<string, ModelPrice> = { ...DEFAULT_PRICES };
  for (const [key, value] of Object.entries(parsed)) {
    const v = value as Record<string, unknown> | null;
    const num = (k: string): number | undefined => {
      const n = v?.[k];
      if (n === undefined) return undefined;
      if (typeof n !== 'number' || !Number.isFinite(n) || n < 0)
        throw new InvariantError(`AI_PRICES["${key}"].${k} must be a non-negative number`);
      return n;
    };
    const input = num('input');
    const output = num('output');
    if (input === undefined || output === undefined)
      throw new InvariantError(`AI_PRICES["${key}"] needs input and output prices`);
    const cacheRead = num('cacheRead');
    const cacheWrite = num('cacheWrite');
    table[key] = {
      input,
      output,
      ...(cacheRead !== undefined ? { cacheRead } : {}),
      ...(cacheWrite !== undefined ? { cacheWrite } : {}),
    };
  }
  return Object.freeze(table);
}

/** Cost in USD rounded to six places (the column is numeric(12,6)); null for an unpriced model. */
export function costUsd(
  table: PriceTable,
  provider: AiProviderName,
  model: string,
  usage: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
  },
): number | null {
  const price = table[`${provider}/${model}`];
  if (!price) return null;
  const micro =
    usage.inputTokens * price.input +
    usage.outputTokens * price.output +
    usage.cacheReadTokens * (price.cacheRead ?? price.input) +
    usage.cacheWriteTokens * (price.cacheWrite ?? price.input);
  return Math.round(micro) / 1_000_000;
}
