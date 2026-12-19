import Anthropic from '@anthropic-ai/sdk';
import type {
  BetaMessage,
  BetaMessageStreamParams,
} from '@anthropic-ai/sdk/resources/beta/messages/messages';
import Groq from 'groq-sdk';
import type {
  ChatCompletion,
  ChatCompletionCreateParamsNonStreaming,
} from 'groq-sdk/resources/chat/completions';
import {
  AiProviderError,
  AiRefusal,
  createTenantContext,
  InMemoryAiUsageStore,
  InvariantError,
} from '@tessera/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createAiGatewayFromEnv, providerFromEnv } from '../src/factory';
import { Gateway } from '../src/gateway';
import { priceTableFromEnv } from '../src/prices';
import { AnthropicProvider, ANTHROPIC_FALLBACK_BETA } from '../src/providers/anthropic';
import { FakeProvider } from '../src/providers/fake';
import { DEFAULT_GROQ_MAX_COMPLETION_TOKENS, GroqProvider } from '../src/providers/groq';
import type { ProviderRequest } from '../src/providers/types';
import { buildPdf } from './pdf';

const ctx = createTenantContext({
  tenantId: '00000000-0000-4000-8000-00000000000b',
  actorType: 'system',
});
const output = z.object({ items: z.array(z.object({ label: z.string() })) });
const answer = JSON.stringify({ items: [{ label: 'Widget' }] });

function message(over: Partial<BetaMessage> = {}): BetaMessage {
  return {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content: [
      { type: 'thinking', thinking: '', signature: 'sig' },
      { type: 'text', text: answer, citations: null },
    ],
    stop_reason: 'end_turn',
    stop_details: null,
    stop_sequence: null,
    usage: {
      input_tokens: 1200,
      output_tokens: 300,
      cache_read_input_tokens: 100,
      cache_creation_input_tokens: 50,
    },
    ...over,
  } as BetaMessage;
}

function anthropicMock(reply: BetaMessage | Error) {
  const calls: BetaMessageStreamParams[] = [];
  const client = {
    beta: {
      messages: {
        stream(params: BetaMessageStreamParams) {
          calls.push(params);
          return {
            finalMessage: () =>
              reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply),
          };
        },
      },
    },
  };
  return { client, calls };
}

function groqMock(reply: ChatCompletion | Error) {
  const calls: ChatCompletionCreateParamsNonStreaming[] = [];
  const client = {
    chat: {
      completions: {
        create(params: ChatCompletionCreateParamsNonStreaming) {
          calls.push(params);
          return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply);
        },
      },
    },
  };
  return { client, calls };
}

function completion(content: string | null, finish: 'stop' | 'length' = 'stop'): ChatCompletion {
  return {
    id: 'c1',
    object: 'chat.completion',
    created: 0,
    model: 'openai/gpt-oss-120b',
    choices: [
      { index: 0, finish_reason: finish, logprobs: null, message: { role: 'assistant', content } },
    ],
    usage: { prompt_tokens: 800, completion_tokens: 90, total_tokens: 890 },
  } as ChatCompletion;
}

describe('Anthropic provider request shape (mocked SDK client)', () => {
  it('sends the PDF as a document block before the text, with strict output, effort and fallback', async () => {
    const { client, calls } = anthropicMock(message());
    const store = new InMemoryAiUsageStore();
    const gateway = new Gateway({ provider: new AnthropicProvider(undefined, client), store });
    const bytes = buildPdf(['Widget 12.50']);
    const result = await gateway.run(ctx, {
      purpose: 'extract_records',
      instruction: 'One item per row.',
      document: { kind: 'pdf', bytes },
      output,
    });

    expect(result.output).toEqual({ items: [{ label: 'Widget' }] });
    const params = calls[0];
    expect(params).toBeDefined();
    expect(params?.model).toBe('claude-opus-5-5');
    expect(params?.betas).toEqual([ANTHROPIC_FALLBACK_BETA]);
    expect(params?.fallbacks).toBe('default');
    expect(params?.output_config?.effort).toBe('medium');
    expect(params?.output_config?.format?.type).toBe('json_schema');
    expect(params?.output_config?.format?.schema).toMatchObject({ additionalProperties: false });
    // Parameters this model rejects are never sent.
    for (const banned of ['thinking', 'temperature', 'top_p', 'top_k', 'tool_choice'])
      expect(params).not.toHaveProperty(banned);
    const content = params?.messages[0]?.content;
    expect(Array.isArray(content) && content.map((b) => b.type)).toEqual(['document', 'text']);
    const doc = Array.isArray(content) ? content[0] : undefined;
    expect(doc).toMatchObject({
      type: 'document',
      source: {
        type: 'base64',
        media_type: 'application/pdf',
        data: Buffer.from(bytes).toString('base64'),
      },
    });
    expect(params?.messages).toHaveLength(1);

    expect(result.usage).toEqual({
      inputTokens: 1200,
      outputTokens: 300,
      cacheReadTokens: 100,
      cacheWriteTokens: 50,
      // 1200*4 + 300*20 + 100*0.2 + 50*5 = 11070 micro-dollars
      costUsd: 0.01107,
    });
    expect(store.rows[0]).toMatchObject({
      provider: 'anthropic',
      model: 'claude-opus-5-5',
      costUsd: 0.01107,
    });
  });

  it('uses high effort for configuration generation and sends text documents inline', async () => {
    const { client, calls } = anthropicMock(message());
    const gateway = new Gateway({
      provider: new AnthropicProvider('claude-opus-5-5', client),
      store: new InMemoryAiUsageStore(),
    });
    await gateway.run(ctx, {
      purpose: 'generate_config',
      instruction: 'Describe a page.',
      document: { kind: 'text', text: 'hello' },
      output,
    });
    expect(calls[0]?.output_config?.effort).toBe('high');
    const content = calls[0]?.messages[0]?.content;
    expect(Array.isArray(content) && content.map((b) => b.type)).toEqual(['text']);
  });

  it('checks stop_reason first: refusal becomes AiRefusal with its category', async () => {
    const { client } = anthropicMock(
      message({
        stop_reason: 'refusal',
        stop_details: {
          type: 'refusal',
          category: 'cyber',
          explanation: 'declined',
          fallback_credit_token: null,
          fallback_has_prefill_claim: null,
          recommended_model: null,
        },
        content: [],
      }),
    );
    const store = new InMemoryAiUsageStore();
    const gateway = new Gateway({ provider: new AnthropicProvider(undefined, client), store });
    const error = await gateway
      .run(ctx, { purpose: 'extract_records', instruction: 'x', output })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AiRefusal);
    expect((error as AiRefusal).category).toBe('cyber');
    expect(store.rows[0]).toMatchObject({ outcome: 'refused', detail: 'cyber', inputTokens: 1200 });
  });

  it('treats max_tokens as a failure and maps typed SDK errors', async () => {
    const truncated = new AnthropicProvider(
      undefined,
      anthropicMock(message({ stop_reason: 'max_tokens' })).client,
    );
    const req: ProviderRequest = {
      purpose: 'extract_records',
      system: 's',
      instruction: 'x',
      jsonSchema: {},
      schemaName: 'out',
      effort: 'medium',
      attempt: 0,
    };
    await expect(truncated.complete(req)).rejects.toThrow(/max_tokens/);
    const limited = new AnthropicProvider(
      undefined,
      anthropicMock(Anthropic.APIError.generate(429, {}, 'slow down', new Headers())).client,
    );
    const error = await limited.complete(req).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AiProviderError);
    expect((error as AiProviderError).retryable).toBe(true);
  });
});

describe('Groq provider request shape (mocked SDK client)', () => {
  it('sends page-marked text and a strict json_schema, and reports pages without text', async () => {
    const { client, calls } = groqMock(completion(answer));
    const store = new InMemoryAiUsageStore();
    const gateway = new Gateway({ provider: new GroqProvider(undefined, client), store });
    expect(gateway.nativePdf).toBe(false);
    const result = await gateway.run(ctx, {
      purpose: 'extract_records',
      instruction: 'One item per row.',
      document: { kind: 'pdf', bytes: buildPdf(['Widget 12.50', '', 'Gadget 3.00']) },
      output,
      outputName: 'items output',
    });

    expect(result.pdfText).toEqual({ pageCount: 3, unreadablePages: [2] });
    const params = calls[0];
    expect(params?.model).toBe('openai/gpt-oss-120b');
    expect(params?.reasoning_effort).toBe('medium');
    expect(params?.response_format).toMatchObject({
      type: 'json_schema',
      json_schema: { name: 'items_output', strict: true },
    });
    const schema = (params?.response_format as { json_schema: { schema: Record<string, unknown> } })
      .json_schema.schema;
    expect(schema).toMatchObject({ additionalProperties: false, required: ['items'] });
    expect(params).not.toHaveProperty('stream');
    expect(params).not.toHaveProperty('tools');
    const user = params?.messages[1]?.content as string;
    expect(params?.messages[0]?.role).toBe('system');
    expect(user).toContain('--- page 1 ---\nWidget 12.50');
    expect(user).toContain('--- page 2 ---\n[no extractable text]');
    expect(user).toContain('--- page 3 ---\nGadget 3.00');
    expect(result.usage).toMatchObject({ inputTokens: 800, outputTokens: 90, costUsd: null });
    expect(store.rows[0]).toMatchObject({ provider: 'groq', costUsd: null, outcome: 'ok' });
  });

  it('prices Groq calls from AI_PRICES', async () => {
    const { client } = groqMock(completion(answer));
    const prices = priceTableFromEnv({
      AI_PRICES: JSON.stringify({ 'groq/openai/gpt-oss-120b': { input: 0.15, output: 0.6 } }),
    });
    expect(prices['anthropic/claude-opus-5-5']).toBeDefined();
    const priced = new Gateway({
      provider: new GroqProvider('openai/gpt-oss-120b', client),
      store: new InMemoryAiUsageStore(),
      prices,
    });
    const result = await priced.run(ctx, { purpose: 'extract_records', instruction: 'x', output });
    // 800*0.15 + 90*0.6 = 174 micro-dollars
    expect(result.usage.costUsd).toBe(0.000174);
  });

  it('refuses a model without strict JSON Schema support at startup', () => {
    expect(() => new GroqProvider('llama-3.3-70b-versatile')).toThrow(InvariantError);
    expect(() => providerFromEnv({ AI_PROVIDER: 'groq', GROQ_MODEL: 'some/other-model' })).toThrow(
      /does not support strict JSON Schema/,
    );
  });

  it('treats an empty or truncated completion as a failure and maps typed SDK errors', async () => {
    const req: ProviderRequest = {
      purpose: 'extract_records',
      system: 's',
      instruction: 'x',
      jsonSchema: {},
      schemaName: 'out',
      effort: 'medium',
      attempt: 0,
    };
    await expect(
      new GroqProvider(undefined, groqMock(completion(null)).client).complete(req),
    ).rejects.toThrow(/no output/);
    await expect(
      new GroqProvider(undefined, groqMock(completion('{"a":', 'length')).client).complete(req),
    ).rejects.toThrow(/length/);
    const waits: number[] = [];
    const limited = groqMock(
      Groq.APIError.generate(429, {}, 'slow down', new Headers({ 'retry-after': '7' })),
    );
    const error = await new GroqProvider(undefined, limited.client, {
      sleep: async (ms) => {
        waits.push(ms);
      },
    })
      .complete(req)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AiProviderError);
    expect((error as AiProviderError).retryable).toBe(true);
    // Three waits of Groq's retry-after (plus a small margin), then the fourth 429 is reported.
    expect(limited.calls).toHaveLength(4);
    expect(waits).toEqual([7250, 7250, 7250]);
    expect((error as Error).message).toMatch(/resets in 7s/);
  });

  it('waits before a call when a limit Groq reported on the last response is used up', async () => {
    const req: ProviderRequest = {
      purpose: 'extract_records',
      system: 's',
      instruction: 'x'.repeat(4000),
      jsonSchema: {},
      schemaName: 'out',
      effort: 'medium',
      attempt: 0,
    };
    let clock = 1_000_000;
    // The first response leaves 200 tokens of an 8,000-a-minute limit, refilling in 42s, and plenty
    // of the daily request limit; the second call needs about 1,000 tokens, so it waits 42s first.
    const headers = [
      new Headers({
        'x-ratelimit-limit-tokens': '8000',
        'x-ratelimit-remaining-tokens': '200',
        'x-ratelimit-reset-tokens': '42s',
        'x-ratelimit-limit-requests': '1000',
        'x-ratelimit-remaining-requests': '998',
        'x-ratelimit-reset-requests': '2m52.8s',
      }),
      new Headers({ 'x-ratelimit-remaining-tokens': '7000', 'x-ratelimit-reset-tokens': '5s' }),
    ];
    const calls: unknown[] = [];
    const client = {
      chat: {
        completions: {
          create(params: ChatCompletionCreateParamsNonStreaming) {
            calls.push(params);
            const h = headers[calls.length - 1] ?? new Headers();
            const data = completion('{}');
            return Object.assign(Promise.resolve(data), {
              withResponse: () => Promise.resolve({ data, response: { headers: h } }),
            });
          },
        },
      },
    };
    const waits: number[] = [];
    const provider = new GroqProvider(undefined, client, {
      now: () => clock,
      sleep: async (ms) => {
        waits.push(ms);
        clock += ms;
      },
    });
    await provider.complete(req);
    expect(waits).toEqual([]);
    await provider.complete(req);
    expect(waits).toEqual([42_250]);
    expect(calls).toHaveLength(2);
  });

  it('stops at once when the used-up limit resets later than the longest wait (a daily limit)', async () => {
    const req: ProviderRequest = {
      purpose: 'extract_records',
      system: 's',
      instruction: 'x',
      jsonSchema: {},
      schemaName: 'out',
      effort: 'medium',
      attempt: 0,
    };
    // No retry-after: the reset of the exhausted limit says how long, 3h12m away.
    const refusal = Groq.APIError.generate(
      429,
      { error: { code: 'rate_limit_exceeded' } },
      'Rate limit reached on requests per day (RPD)',
      new Headers({
        'x-ratelimit-remaining-requests': '0',
        'x-ratelimit-reset-requests': '3h12m',
        'x-ratelimit-remaining-tokens': '7900',
        'x-ratelimit-reset-tokens': '1s',
      }),
    );
    const mock = groqMock(refusal);
    const waits: number[] = [];
    const error = await new GroqProvider(undefined, mock.client, {
      sleep: async (ms) => {
        waits.push(ms);
      },
    })
      .complete(req)
      .catch((e: unknown) => e);
    expect(waits).toEqual([]);
    expect(mock.calls).toHaveLength(1);
    expect(error).toBeInstanceOf(AiProviderError);
    expect((error as AiProviderError).retryable).toBe(true);
    expect((error as Error).message).toMatch(/requests limit is used up; it resets in 3h 12m/);
    expect((error as Error).message).toMatch(/GROQ_MAX_RATE_LIMIT_WAIT_SECONDS \(90s\)/);
  });

  it('waits and retries a 413 that Groq marks rate_limit_exceeded', async () => {
    const req: ProviderRequest = {
      purpose: 'extract_records',
      system: 's',
      instruction: 'x',
      jsonSchema: {},
      schemaName: 'out',
      effort: 'medium',
      attempt: 0,
    };
    const tooLarge = Groq.APIError.generate(
      413,
      { error: { code: 'rate_limit_exceeded' } },
      'rate_limit_exceeded: Request too large on tokens per minute (TPM)',
      new Headers({ 'retry-after': '2' }),
    );
    let n = 0;
    const calls: unknown[] = [];
    const client = {
      chat: {
        completions: {
          create(params: ChatCompletionCreateParamsNonStreaming) {
            calls.push(params);
            n += 1;
            return n === 1 ? Promise.reject(tooLarge) : Promise.resolve(completion('{}'));
          },
        },
      },
    };
    const waits: number[] = [];
    const out = await new GroqProvider(undefined, client, {
      sleep: async (ms) => {
        waits.push(ms);
      },
    }).complete(req);
    expect(out.kind).toBe('output');
    expect(calls).toHaveLength(2);
    expect(waits).toEqual([2250]);
  });

  it('sends an output cap, and explains a cut-off, an oversized request and invalid JSON', async () => {
    const req: ProviderRequest = {
      purpose: 'extract_records',
      system: 's',
      instruction: 'x',
      jsonSchema: {},
      schemaName: 'out',
      effort: 'medium',
      attempt: 0,
    };
    const ok = groqMock(completion('{}'));
    await new GroqProvider(undefined, ok.client).complete(req);
    expect(ok.calls[0]?.max_completion_tokens).toBe(DEFAULT_GROQ_MAX_COMPLETION_TOKENS);
    const capped = groqMock(completion('{}'));
    await new GroqProvider(undefined, capped.client, { maxCompletionTokens: 20000 }).complete(req);
    expect(capped.calls[0]?.max_completion_tokens).toBe(20000);
    await expect(
      new GroqProvider(undefined, groqMock(completion('{"a":', 'length')).client).complete(req),
    ).rejects.toThrow(/GROQ_MAX_COMPLETION_TOKENS/);
    await expect(
      new GroqProvider(
        undefined,
        groqMock(Groq.APIError.generate(413, {}, 'Request too large', new Headers())).client,
      ).complete(req),
    ).rejects.toThrow(/larger than a Groq account limit allows/);
    await expect(
      new GroqProvider(
        undefined,
        groqMock(
          Groq.APIError.generate(
            400,
            { error: { code: 'json_validate_failed' } },
            'json_validate_failed',
            new Headers(),
          ),
        ).client,
      ).complete(req),
    ).rejects.toThrow(/not valid JSON/);
    expect(() => new GroqProvider(undefined, undefined, { maxCompletionTokens: 10 })).toThrow(
      InvariantError,
    );
  });
});

describe('providerFromEnv', () => {
  it('selects the provider named by AI_PROVIDER without reading any credential', () => {
    expect(providerFromEnv({}).name).toBe('anthropic');
    expect(providerFromEnv({ AI_PROVIDER: 'anthropic', AI_MODEL: 'claude-sonnet-5-5' }).model).toBe(
      'claude-sonnet-5-5',
    );
    expect(providerFromEnv({ AI_PROVIDER: 'groq' }).model).toBe('openai/gpt-oss-120b');
    expect(
      (
        providerFromEnv({
          AI_PROVIDER: 'groq',
          GROQ_MAX_COMPLETION_TOKENS: '16000',
        }) as GroqProvider
      ).maxCompletionTokens,
    ).toBe(16000);
    expect(
      (
        providerFromEnv({
          AI_PROVIDER: 'groq',
          GROQ_MAX_RATE_LIMIT_WAIT_SECONDS: '600',
        }) as GroqProvider
      ).maxRateLimitWaitMs,
    ).toBe(600_000);
    expect(() =>
      providerFromEnv({ AI_PROVIDER: 'groq', GROQ_MAX_COMPLETION_TOKENS: 'lots' }),
    ).toThrow(/GROQ_MAX_COMPLETION_TOKENS/);
    expect(providerFromEnv({ AI_PROVIDER: 'fake' })).toBeInstanceOf(FakeProvider);
    expect(() => providerFromEnv({ AI_PROVIDER: 'other' })).toThrow(/AI_PROVIDER must be one of/);
  });

  it('rejects malformed prices and limits at startup', () => {
    const store = new InMemoryAiUsageStore();
    expect(() => createAiGatewayFromEnv(store, { AI_PROVIDER: 'fake', AI_PRICES: '{' })).toThrow(
      /AI_PRICES/,
    );
    expect(() =>
      createAiGatewayFromEnv(store, { AI_PROVIDER: 'fake', AI_PRICES: '{"fake/x": {"input": 1}}' }),
    ).toThrow(/input and output/);
    expect(() =>
      createAiGatewayFromEnv(store, { AI_PROVIDER: 'fake', AI_DEFAULT_MONTHLY_TOKENS: 'many' }),
    ).toThrow(/AI_DEFAULT_MONTHLY_TOKENS/);
  });
});
