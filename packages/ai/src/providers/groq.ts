import Groq from 'groq-sdk';
import type {
  ChatCompletion,
  ChatCompletionCreateParamsNonStreaming,
} from 'groq-sdk/resources/chat/completions';
import { AiProviderError, InvariantError } from '@tessera/core';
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

/** The slice of the SDK client this provider uses; tests pass a mock with the same shape. */
export interface GroqClientLike {
  chat: {
    completions: {
      create(params: ChatCompletionCreateParamsNonStreaming): Promise<ChatCompletion>;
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

  constructor(
    readonly model: string = DEFAULT_GROQ_MODEL,
    client?: GroqClientLike,
  ) {
    if (!GROQ_STRICT_MODELS.includes(model))
      throw new InvariantError(
        `GROQ_MODEL "${model}" does not support strict JSON Schema output; use one of ${GROQ_STRICT_MODELS.join(', ')}`,
      );
    this.client = client ?? null;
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
      this.client = new Groq({ apiKey });
    }
    const client = this.client;
    let completion: ChatCompletion;
    try {
      completion = await client.chat.completions.create(this.buildParams(request));
    } catch (e) {
      throw mapError(e);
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
      throw new AiProviderError('The AI model stopped before finishing its output (length).');
    const text = choice?.message.content ?? '';
    if (text.trim().length === 0)
      throw new AiProviderError(`The AI model returned no output (finish reason ${stopReason}).`);
    return { kind: 'output', text, model: completion.model || this.model, stopReason, usage };
  }
}

function mapError(e: unknown): AiProviderError {
  if (e instanceof Groq.RateLimitError)
    return new AiProviderError('The AI provider is rate limiting requests; try again shortly.', {
      retryable: true,
      status: 429,
    });
  if (e instanceof Groq.AuthenticationError || e instanceof Groq.PermissionDeniedError)
    return new AiProviderError('The AI provider rejected the credentials (check GROQ_API_KEY).', {
      status: e.status,
    });
  if (e instanceof Groq.BadRequestError)
    return new AiProviderError(`The AI provider rejected the request: ${e.message}`, {
      status: 400,
    });
  if (e instanceof Groq.InternalServerError)
    return new AiProviderError('The AI provider had an internal error; try again.', {
      retryable: true,
      status: e.status,
    });
  if (e instanceof Groq.APIConnectionError)
    return new AiProviderError('The AI provider could not be reached.', { retryable: true });
  if (e instanceof Groq.APIError)
    return new AiProviderError(`The AI provider failed: ${e.message}`, {
      ...(typeof e.status === 'number' ? { status: e.status } : {}),
    });
  if (e instanceof AiProviderError) return e;
  return new AiProviderError(
    `The AI provider call failed: ${e instanceof Error ? e.message : String(e)}`,
  );
}
