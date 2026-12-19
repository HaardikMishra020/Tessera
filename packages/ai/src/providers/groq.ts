import Groq from 'groq-sdk';
import type {
  ChatCompletion,
  ChatCompletionCreateParamsNonStreaming,
} from 'groq-sdk/resources/chat/completions';
import { AiProviderError, InvariantError } from '@tessera/core';
import { RateLimitTracker, formatWait, retryAfterMs, type LimitWait } from './rate-limits';
import type { ModelProvider, ProviderRequest, ProviderResponse } from './types';
import { userText } from './types';

export const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-120b';

/**
 * Groq models that support strict JSON Schema output (`response_format.json_schema.strict`).
 * Any other model is refused at startup rather than silently falling back to a weaker JSON mode
 * (R3.8a). Update this list when Groq adds strict support to another model.
 */
export const GROQ_STRICT_MODELS: readonly string[] = Object.freeze([
  'openai/gpt-oss-20b',
  'openai/gpt-oss-120b',
  'qwen/qwen3.8-27b',
  'meta-models/muse-spark-open',
]);

/**
 * Output cap sent as `max_completion_tokens`. Without one Groq applies a small default (3,072 on
 * gpt-oss-120b as of 2026-12-19), which reasoning alone can use up, so a document's JSON was cut
 * off (`length`, or 400 `json_validate_failed`). Groq also counts the cap towards a request's size
 * against the account's tokens-per-minute limit (8,000 on the free tier), so the default leaves
 * room for a two-page statement and still fits that tier. `GROQ_MAX_COMPLETION_TOKENS` overrides it.
 */
export const DEFAULT_GROQ_MAX_COMPLETION_TOKENS = 9000;

/**
 * The longest single wait for a rate limit to refill before the call gives up and reports when
 * the limit resets. Groq enforces several limits at once over different windows (per minute, per
 * day, and others on some tiers); a per-minute limit refills within this, a daily one does not,
 * and holding a worker for hours would be worse than a clear error. `GROQ_MAX_RATE_LIMIT_WAIT_SECONDS`
 * overrides it.
 */
export const DEFAULT_GROQ_MAX_RATE_LIMIT_WAIT_MS = 90_000;
/** Refusals waited out per call before giving up. */
const RATE_LIMIT_RETRIES = 3;
/** A refusal that names no reset and no exhausted limit waits this long. */
const UNKNOWN_RESET_WAIT_MS = 15_000;
/** Added to each wait so the call lands after the refill, not on it. */
const WAIT_MARGIN_MS = 250;

export interface GroqProviderOptions {
  maxCompletionTokens?: number;
  maxRateLimitWaitMs?: number;
  /** Test hook for the clock rate-limit resets are measured against. */
  now?: () => number;
  /** Test hook for the rate-limit wait. */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * The slice of the SDK client this provider uses; tests pass a mock with the same shape. The
 * SDK's promise also has `withResponse()`, which gives the rate-limit headers of a success.
 */
export interface GroqClientLike {
  chat: {
    completions: {
      create(params: ChatCompletionCreateParamsNonStreaming): Promise<ChatCompletion> & {
        withResponse?: () => Promise<{ data: ChatCompletion; response: { headers: Headers } }>;
      };
    };
  };
}

/**
 * Groq through `groq-sdk` (ADR 0010), for the product owner's testing. Groq reads no PDFs: the
 * gateway sends locally extracted text with page markers instead (pdf-text.ts). Structured output
 * through strict `json_schema` (no streaming, no tools: Groq does not support them with structured
 * outputs). The key comes from `GROQ_API_KEY` and is read only when the first call is made.
 */
export class GroqProvider implements ModelProvider {
  readonly name = 'groq' as const;
  readonly capabilities = { nativePdf: false, strictSchema: true, vision: false };
  private client: GroqClientLike | null;
  readonly maxCompletionTokens: number;
  readonly maxRateLimitWaitMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  /** Limits as Groq last reported them, shared by every call through this provider. */
  readonly limits = new RateLimitTracker();

  constructor(
    readonly model: string = DEFAULT_GROQ_MODEL,
    client?: GroqClientLike,
    options: GroqProviderOptions = {},
  ) {
    const cap = options.maxCompletionTokens ?? DEFAULT_GROQ_MAX_COMPLETION_TOKENS;
    if (!Number.isInteger(cap) || cap < 256)
      throw new InvariantError(
        `GROQ_MAX_COMPLETION_TOKENS must be a whole number of at least 256; got "${String(cap)}"`,
      );
    this.maxCompletionTokens = cap;
    const maxWait = options.maxRateLimitWaitMs ?? DEFAULT_GROQ_MAX_RATE_LIMIT_WAIT_MS;
    if (!Number.isFinite(maxWait) || maxWait < 0)
      throw new InvariantError(
        `GROQ_MAX_RATE_LIMIT_WAIT_SECONDS must be zero or more; got "${String(maxWait / 1000)}"`,
      );
    this.maxRateLimitWaitMs = maxWait;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    if (!GROQ_STRICT_MODELS.includes(model))
      throw new InvariantError(
        `GROQ_MODEL "${model}" does not support strict JSON Schema output; use one of ${GROQ_STRICT_MODELS.join(', ')}`,
      );
    this.client = client ?? null;
  }

  /** Sleeps until a limit refills, or throws when the refill is further off than allowed. */
  private async waitOrGiveUp(wait: LimitWait): Promise<void> {
    if (wait.ms > this.maxRateLimitWaitMs) throw rateLimitError(wait, this.maxRateLimitWaitMs);
    await this.sleep(wait.ms + WAIT_MARGIN_MS);
  }

  buildParams(request: ProviderRequest): ChatCompletionCreateParamsNonStreaming {
    if (request.document?.kind === 'pdf')
      throw new InvariantError('Groq reads no PDFs: the gateway must send extracted text');
    return {
      model: this.model,
      messages: [
        { role: 'system', content: request.system },
        { role: 'user', content: userText(request) },
      ],
      max_completion_tokens: this.maxCompletionTokens,
      response_format: {
        type: 'json_schema',
        json_schema: { name: request.schemaName, strict: true, schema: request.jsonSchema },
      },
      // gpt-oss models take a reasoning effort; the others keep their default.
      ...(this.model.startsWith('openai/gpt-oss-') ? { reasoning_effort: request.effort } : {}),
    };
  }

  async complete(request: ProviderRequest): Promise<ProviderResponse> {
    if (!this.client) {
      const apiKey = process.env['GROQ_API_KEY'];
      if (!apiKey)
        throw new AiProviderError('GROQ_API_KEY is not set; the Groq provider cannot run.');
      // maxRetries 0: this provider is the one retry policy, so waits follow every limit.
      this.client = new Groq({ apiKey, maxRetries: 0 });
    }
    const client = this.client;
    const params = this.buildParams(request);
    const estimated = estimateInputTokens(params);
    let completion: ChatCompletion;
    for (let refusals = 0; ;) {
      // Wait first when a limit Groq reported is too low for this request, whatever its window.
      const ahead = this.limits.waitBefore(estimated, this.now());
      if (ahead) await this.waitOrGiveUp(ahead);
      try {
        const pending = client.chat.completions.create(params);
        if (pending.withResponse) {
          const { data, response } = await pending.withResponse();
          this.limits.observe(response.headers, this.now());
          completion = data;
        } else {
          completion = await pending;
        }
        break;
      } catch (e) {
        const now = this.now();
        this.limits.observe(headersOf(e), now);
        // A refusal for a limit (429, or 413 rate_limit_exceeded): wait as long as Groq says the
        // used-up limit needs, whichever window it is, then try again. R3.6 keeps the tenant's
        // monthly allowance separate. Anything else is mapped and thrown.
        if (!isRateLimited(e)) throw mapError(e, this.maxCompletionTokens);
        refusals += 1;
        const wait = refusalWait(e, this.limits.exhausted(now), now);
        if (refusals > RATE_LIMIT_RETRIES) throw rateLimitError(wait, this.maxRateLimitWaitMs);
        await this.waitOrGiveUp(wait);
      }
    }
    const usage = {
      inputTokens: completion.usage?.prompt_tokens ?? 0,
      outputTokens: completion.usage?.completion_tokens ?? 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    };
    const choice = completion.choices[0];
    const stopReason = choice?.finish_reason ?? 'unknown';
    if (stopReason === 'length')
      throw new AiProviderError(
        `The AI model stopped before finishing its output (length, ${this.maxCompletionTokens} tokens); raise GROQ_MAX_COMPLETION_TOKENS.`,
      );
    const text = choice?.message.content ?? '';
    if (text.trim().length === 0)
      throw new AiProviderError(`The AI model returned no output (finish reason ${stopReason}).`);
    return { kind: 'output', text, model: completion.model || this.model, stopReason, usage };
  }
}

// Errors are read by shape, not `instanceof`: a second copy of groq-sdk in the dependency tree
// would make every `instanceof` check fail.
function statusOf(e: unknown): number | null {
  const status = (e as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : null;
}

function headersOf(e: unknown): Headers | null {
  const headers = (e as { headers?: unknown } | null)?.headers;
  return headers instanceof Headers ? headers : null;
}

/**
 * A 429, or a 413 whose code is `rate_limit_exceeded`: Groq sizes a request against what the
 * account used in each limit's window, so the same request can pass once the window refills.
 */
function isRateLimited(e: unknown): boolean {
  const status = statusOf(e);
  if (status === 429) return true;
  return status === 413 && e instanceof Error && /rate_limit_exceeded/.test(e.message);
}

/** How long a refusal asks to wait: `retry-after`, else the longest used-up limit's reset. */
function refusalWait(e: unknown, exhausted: LimitWait | null, now: number): LimitWait {
  const after = retryAfterMs(headersOf(e), now);
  if (after !== null && (!exhausted || after >= exhausted.ms))
    return { ms: after, kind: exhausted?.kind ?? 'retry-after' };
  return exhausted ?? { ms: UNKNOWN_RESET_WAIT_MS, kind: 'unknown' };
}

/** A rough input size, for comparing with a reported token allowance (4 characters a token). */
function estimateInputTokens(params: ChatCompletionCreateParamsNonStreaming): number {
  const chars =
    params.messages.reduce(
      (n, m) => n + (typeof m.content === 'string' ? m.content.length : 0),
      0,
    ) + JSON.stringify(params.response_format ?? {}).length;
  return Math.ceil(chars / 4);
}

function limitName(kind: string): string {
  if (kind === 'retry-after' || kind === 'unknown') return 'rate limit';
  return `${kind} limit`;
}

function rateLimitError(wait: LimitWait, maxWaitMs: number): AiProviderError {
  const tooLong = wait.ms > maxWaitMs;
  return new AiProviderError(
    `Groq's ${limitName(wait.kind)} is used up; it resets in ${formatWait(wait.ms)}.` +
      (tooLong
        ? ` That is longer than GROQ_MAX_RATE_LIMIT_WAIT_SECONDS (${Math.round(maxWaitMs / 1000)}s), so the call stopped instead of waiting.`
        : ' The call waited and was refused again.') +
      ' Try again after the reset, or move the Groq account to a higher tier.',
    { retryable: true, status: 429 },
  );
}

function mapError(e: unknown, maxCompletionTokens: number): AiProviderError {
  if (e instanceof AiProviderError) return e;
  const status = statusOf(e);
  const message = e instanceof Error ? e.message : String(e);
  if (status === 401 || status === 403)
    return new AiProviderError('The AI provider rejected the credentials (check GROQ_API_KEY).', {
      status,
    });
  if (status === 400 && /json_validate_failed/.test(message))
    return new AiProviderError(
      `The AI model's output was not valid JSON for the schema (json_validate_failed); usually it was cut off at ${maxCompletionTokens} tokens. Raise GROQ_MAX_COMPLETION_TOKENS, or try again.`,
      { status },
    );
  if (status === 400)
    return new AiProviderError(`The AI provider rejected the request: ${message}`, { status });
  if (status === 413)
    return new AiProviderError(
      `The request is larger than a Groq account limit allows in one go (the document plus GROQ_MAX_COMPLETION_TOKENS=${maxCompletionTokens}). Lower GROQ_MAX_COMPLETION_TOKENS, split the document, or move the Groq account to a higher tier.`,
      { status },
    );
  if (status !== null && status >= 500)
    return new AiProviderError('The AI provider had an internal error; try again.', {
      retryable: true,
      status,
    });
  if (
    e instanceof Groq.APIConnectionError ||
    (e instanceof Error && e.name === 'APIConnectionError')
  )
    return new AiProviderError('The AI provider could not be reached.', { retryable: true });
  if (status !== null) return new AiProviderError(`The AI provider failed: ${message}`, { status });
  return new AiProviderError(`The AI provider call failed: ${message}`);
}
