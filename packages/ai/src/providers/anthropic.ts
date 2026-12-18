import Anthropic from '@anthropic-ai/sdk';
import type {
  BetaContentBlockParam,
  BetaMessage,
  BetaMessageStreamParams,
} from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { AiProviderError } from '@tessera/core';
import type { ModelProvider, ProviderRequest, ProviderResponse, ProviderUsage } from './types';
import { userText } from './types';

export const DEFAULT_ANTHROPIC_MODEL = 'claude-opus-5-5';
/** Server-side refusal fallback (ADR 0010, item 4): a policy decline is re-run on a fallback model. */
export const ANTHROPIC_FALLBACK_BETA = 'server-side-fallback-2026-07-01';
/** Streaming removes the HTTP timeout concern, so the model gets room for large extractions. */
const MAX_TOKENS = 64_000;

/** The slice of the SDK client this provider uses; tests pass a mock with the same shape. */
export interface AnthropicClientLike {
  beta: {
    messages: {
      stream(params: BetaMessageStreamParams): { finalMessage(): Promise<BetaMessage> };
    };
  };
}

/**
 * Claude through `@anthropic-ai/sdk` (ADR 0010). Native PDF input as a `document` block placed
 * before the text; structured output through `output_config.format` with the strict JSON Schema
 * (tenant entity schemas are dynamic, so `zodOutputFormat` does not apply); effort set explicitly;
 * adaptive thinking left at the model's default (no `thinking`, `temperature`, `top_p`, `top_k`
 * or prefill: this model rejects them); streaming with `finalMessage()`.
 *
 * The client is created on first use with the SDK's default credential resolution
 * (`ANTHROPIC_API_KEY`, or an `ant auth login` profile), so importing or constructing this
 * provider never needs a key.
 */
export class AnthropicProvider implements ModelProvider {
  readonly name = 'anthropic' as const;
  readonly capabilities = { nativePdf: true, strictSchema: true, vision: true };
  private client: AnthropicClientLike | null;

  constructor(
    readonly model: string = DEFAULT_ANTHROPIC_MODEL,
    client?: AnthropicClientLike,
  ) {
    this.client = client ?? null;
  }

  /** The request body for one attempt; exported through the class for request-shape tests. */
  buildParams(request: ProviderRequest): BetaMessageStreamParams {
    const content: BetaContentBlockParam[] = [];
    if (request.document?.kind === 'pdf')
      content.push({
        type: 'document',
        source: { type: 'base64', media_type: 'application/pdf', data: request.document.base64 },
      });
    content.push({ type: 'text', text: userText(request) });
    return {
      model: this.model,
      max_tokens: MAX_TOKENS,
      betas: [ANTHROPIC_FALLBACK_BETA],
      fallbacks: 'default',
      system: request.system,
      output_config: {
        effort: request.effort,
        format: { type: 'json_schema', schema: request.jsonSchema },
      },
      messages: [{ role: 'user', content }],
    };
  }

  async complete(request: ProviderRequest): Promise<ProviderResponse> {
    const client = (this.client ??= new Anthropic());
    let message: BetaMessage;
    try {
      message = await client.beta.messages.stream(this.buildParams(request)).finalMessage();
    } catch (e) {
      throw mapError(e);
    }
    const usage = usageOf(message);
    const stopReason = message.stop_reason ?? 'unknown';
    // stop_reason first: content is only meaningful once we know the turn ended normally.
    if (stopReason === 'refusal')
      return {
        kind: 'refusal',
        category: message.stop_details?.category ?? null,
        explanation: message.stop_details?.explanation ?? null,
        model: message.model,
        stopReason,
        usage,
      };
    if (stopReason === 'max_tokens' || stopReason === 'model_context_window_exceeded')
      throw new AiProviderError(
        `The AI model stopped before finishing its output (${stopReason}).`,
      );
    const text = message.content
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('');
    if (text.trim().length === 0)
      throw new AiProviderError(`The AI model returned no output (stop reason ${stopReason}).`);
    return { kind: 'output', text, model: message.model, stopReason, usage };
  }
}

function usageOf(message: BetaMessage): ProviderUsage {
  return {
    inputTokens: message.usage.input_tokens,
    outputTokens: message.usage.output_tokens,
    cacheReadTokens: message.usage.cache_read_input_tokens ?? 0,
    cacheWriteTokens: message.usage.cache_creation_input_tokens ?? 0,
  };
}

/** Typed SDK errors to AiProviderError. The SDK has already retried what it can (2 retries). */
function mapError(e: unknown): AiProviderError {
  if (e instanceof Anthropic.CredentialsError)
    return new AiProviderError(
      'No Anthropic credentials found (set ANTHROPIC_API_KEY or run ant auth login).',
    );
  if (e instanceof Anthropic.RateLimitError)
    return new AiProviderError('The AI provider is rate limiting requests; try again shortly.', {
      retryable: true,
      status: 429,
    });
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError)
    return new AiProviderError(
      'The AI provider rejected the credentials (set ANTHROPIC_API_KEY or run ant auth login).',
      { status: e.status },
    );
  if (e instanceof Anthropic.BadRequestError)
    return new AiProviderError(`The AI provider rejected the request: ${e.message}`, {
      status: 400,
    });
  if (e instanceof Anthropic.InternalServerError)
    return new AiProviderError('The AI provider had an internal error; try again.', {
      retryable: true,
      status: e.status,
    });
  if (e instanceof Anthropic.APIConnectionError)
    return new AiProviderError('The AI provider could not be reached.', { retryable: true });
  if (e instanceof Anthropic.APIError)
    return new AiProviderError(`The AI provider failed: ${e.message}`, { status: e.status });
  if (e instanceof AiProviderError) return e;
  return new AiProviderError(
    `The AI provider call failed: ${e instanceof Error ? e.message : String(e)}`,
  );
}
