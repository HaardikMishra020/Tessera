import type { ZodType } from 'zod';
import { DomainError } from './errors';
import type { TenantContext } from './tenant-context';

/**
 * The AI gateway contract (Spec 03 section 5.2, ADR 0006, ADR 0010). Feature code depends on this
 * interface only; `@tessera/ai` implements it over a provider and is the one package allowed to
 * import a provider SDK (R3.1). Every call is tenant-scoped, limited and logged in `ai_usage`.
 */

/** What a call is for. Usage is reported per purpose (R3.25). */
export const AI_PURPOSES = ['extract_records', 'generate_config', 'suggest_mapping'] as const;
export type AiPurpose = (typeof AI_PURPOSES)[number];

/** How hard the model should work. Defaults per purpose: extraction `medium`, generation `high`. */
export type AiEffort = 'low' | 'medium' | 'high';

/** The provider names `AI_PROVIDER` accepts (R3.8a). */
export type AiProviderName = 'anthropic' | 'groq' | 'fake';

/** A document the model reads: PDF bytes, or text the caller already holds. */
export type AiDocument = { kind: 'pdf'; bytes: Uint8Array } | { kind: 'text'; text: string };

export interface AiRequest<T> {
  purpose: AiPurpose;
  /** What to do, written by the platform or an administrator. Never holds secrets (R3.7). */
  instruction: string;
  document?: AiDocument;
  /** Samples and definitions, already redacted with `redactSensitive` (R3.7). */
  context?: string;
  /** The caller's schema; the output is validated with it after the provider's constraint (R3.3). */
  output: ZodType<T>;
  /**
   * The JSON Schema sent to the provider for constrained decoding. Optional: when omitted the
   * gateway derives it from `output` with Zod's JSON Schema conversion. Callers whose Zod schema
   * cannot be represented (transforms, refinements on dates) pass it explicitly.
   */
  outputJsonSchema?: Record<string, unknown>;
  /** A short name for the schema (letters, digits, `_` and `-`), shown to the provider. */
  outputName?: string;
  effort?: AiEffort;
  /** The connector run this call serves, recorded on the usage row. */
  runId?: string;
}

export interface AiUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** USD from the configured price table; null when the model is not in the table (never a guess). */
  costUsd: number | null;
}

export interface AiResult<T> {
  output: T;
  /** Summed over every attempt of this call (the validation retry included). */
  usage: AiUsage;
  provider: AiProviderName;
  /** The model that answered (with a server-side fallback this can differ from the configured one). */
  model: string;
  stopReason: string;
  /** 1, or 2 when the first output failed validation and the retry succeeded. */
  attempts: number;
  durationMs: number;
  /**
   * For a PDF sent as locally extracted text (a provider without native PDF input): the page
   * count and the 1-based pages that had no extractable text, which the model never saw (R3.8b).
   * Absent when the provider read the PDF itself or the document was text.
   */
  pdfText?: { pageCount: number; unreadablePages: number[] };
}

export interface AiGateway {
  /** The provider and model this gateway uses, for run records and gate evidence. */
  readonly provider: AiProviderName;
  readonly model: string;
  /** Whether the provider reads PDFs itself (ADR 0010); false means pages go as extracted text. */
  readonly nativePdf: boolean;
  /** @throws AiRefusal | AiOutputInvalid | AiLimitExceeded | AiProviderError */
  run<T>(ctx: TenantContext, request: AiRequest<T>): Promise<AiResult<T>>;
}

/** The model declined the request (R3.4). `category` is the provider's policy category, if any. */
export class AiRefusal extends DomainError {
  readonly category: string | null;
  constructor(category: string | null, explanation?: string | null) {
    super(
      'ai_refused',
      category
        ? `The AI model declined the request (category: ${category}).`
        : 'The AI model declined the request.',
      422,
      { category, explanation: explanation ?? null },
    );
    this.category = category;
  }
}

export interface AiOutputProblem {
  path: string;
  message: string;
}

/** The output failed the caller's schema twice (R3.3). The message names the first problem. */
export class AiOutputInvalid extends DomainError {
  readonly problems: readonly AiOutputProblem[];
  constructor(problems: readonly AiOutputProblem[]) {
    const first = problems[0];
    super(
      'ai_output_invalid',
      first
        ? `The AI output did not match the expected schema: ${first.path || '(root)'}: ${first.message}`
        : 'The AI output did not match the expected schema.',
      422,
      { problems },
    );
    this.problems = problems;
  }
}

/** The tenant has used its monthly token allowance; the provider was not contacted (R3.6). */
export class AiLimitExceeded extends DomainError {
  readonly usedTokens: number;
  readonly limitTokens: number;
  constructor(usedTokens: number, limitTokens: number) {
    super(
      'ai_limit_exceeded',
      `This tenant has used ${usedTokens} of its ${limitTokens} AI tokens this month.`,
      429,
      { usedTokens, limitTokens },
    );
    this.usedTokens = usedTokens;
    this.limitTokens = limitTokens;
  }
}

/** The provider failed (network, rate limit, truncated or empty output). Never carries a key. */
export class AiProviderError extends DomainError {
  readonly retryable: boolean;
  constructor(message: string, options: { retryable?: boolean; status?: number } = {}) {
    super('ai_provider_error', message, 502, {
      retryable: options.retryable ?? false,
      providerStatus: options.status ?? null,
    });
    this.retryable = options.retryable ?? false;
  }
}

/** The outcome recorded on each `ai_usage` row (R3.5). */
export type AiOutcome = 'ok' | 'invalid_output' | 'refused' | 'limit_exceeded' | 'error';

export interface AiUsageEntry {
  purpose: AiPurpose;
  provider: AiProviderName;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number | null;
  durationMs: number;
  attempts: number;
  outcome: AiOutcome;
  /** A short, secret-free note: the refusal category, the first schema problem, the error class. */
  detail: string | null;
  runId: string | null;
}

/**
 * Where the gateway records usage and reads the tenant's allowance. `@tessera/db` implements it
 * with `PgAiUsageStore` (each call in its own tenant scope, so a long model call never holds a
 * transaction open).
 */
export interface AiUsageStore {
  /** Tokens used since the start of the current UTC month, and the tenant's own limit if set. */
  monthToDate(ctx: TenantContext): Promise<{ usedTokens: number; tenantLimit: number | null }>;
  record(ctx: TenantContext, entry: AiUsageEntry): Promise<void>;
}

/** For unit tests: keeps rows in memory. */
export class InMemoryAiUsageStore implements AiUsageStore {
  readonly rows: Array<AiUsageEntry & { tenantId: string }> = [];
  readonly limits = new Map<string, number>();

  async monthToDate(
    ctx: TenantContext,
  ): Promise<{ usedTokens: number; tenantLimit: number | null }> {
    const usedTokens = this.rows
      .filter((r) => r.tenantId === ctx.tenantId)
      .reduce((sum, r) => sum + totalTokens(r), 0);
    return { usedTokens, tenantLimit: this.limits.get(ctx.tenantId) ?? null };
  }

  async record(ctx: TenantContext, entry: AiUsageEntry): Promise<void> {
    this.rows.push({ ...entry, tenantId: ctx.tenantId });
  }
}

/** The tokens a call counts against the monthly allowance: everything the provider processed. */
export function totalTokens(u: {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}): number {
  return u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheWriteTokens;
}

/**
 * Drop the fields an entity type marks `sensitive` from sample values before they reach a model
 * (R3.7). Works on one value object or a list; fields not listed in `fields` are kept.
 */
export function redactSensitive<V extends Record<string, unknown>>(
  values: readonly V[],
  fields: ReadonlyArray<{ key: string; sensitive?: boolean | undefined }>,
): Array<Partial<V>> {
  const drop = new Set(fields.filter((f) => f.sensitive === true).map((f) => f.key));
  return values.map((v) => {
    const copy: Partial<V> = {};
    for (const [k, value] of Object.entries(v)) {
      if (!drop.has(k)) (copy as Record<string, unknown>)[k] = value;
    }
    return copy;
  });
}
