import { InvariantError, type AiProviderName, type AiUsageStore } from '@tessera/core';
import { Gateway } from './gateway';
import { defaultMonthlyTokensFromEnv } from './limits';
import { priceTableFromEnv } from './prices';
import { AnthropicProvider, DEFAULT_ANTHROPIC_MODEL } from './providers/anthropic';
import { DEFAULT_FIXTURES_DIR, FakeProvider, loadFixtures } from './providers/fake';
import {
  DEFAULT_GROQ_MAX_COMPLETION_TOKENS,
  DEFAULT_GROQ_MAX_RATE_LIMIT_WAIT_MS,
  DEFAULT_GROQ_MODEL,
  GroqProvider,
} from './providers/groq';
import type { ModelProvider } from './providers/types';

const PROVIDERS: readonly AiProviderName[] = ['anthropic', 'groq', 'fake'];

/**
 * The provider `AI_PROVIDER` names (R3.8a): `anthropic` (the default, ADR 0010), `groq` or `fake`.
 * Startup fails for an unknown provider or a Groq model without strict JSON Schema output. No
 * credential is read here: each provider resolves its own on the first call.
 */
export function providerFromEnv(env: NodeJS.ProcessEnv = process.env): ModelProvider {
  const name = (env['AI_PROVIDER']?.trim() || 'anthropic') as AiProviderName;
  if (!PROVIDERS.includes(name))
    throw new InvariantError(`AI_PROVIDER must be one of ${PROVIDERS.join(', ')}; got "${name}"`);
  switch (name) {
    case 'anthropic':
      return new AnthropicProvider(env['AI_MODEL']?.trim() || DEFAULT_ANTHROPIC_MODEL);
    case 'groq':
      return new GroqProvider(env['GROQ_MODEL']?.trim() || DEFAULT_GROQ_MODEL, undefined, {
        maxCompletionTokens: groqMaxCompletionTokens(env),
        maxRateLimitWaitMs: groqMaxRateLimitWaitMs(env),
      });
    case 'fake':
      return new FakeProvider(loadFixtures(env['AI_FIXTURES_DIR']?.trim() || DEFAULT_FIXTURES_DIR));
  }
}

function groqMaxCompletionTokens(env: NodeJS.ProcessEnv): number {
  const raw = env['GROQ_MAX_COMPLETION_TOKENS']?.trim();
  if (!raw) return DEFAULT_GROQ_MAX_COMPLETION_TOKENS;
  const n = Number(raw);
  if (!Number.isInteger(n))
    throw new InvariantError(`GROQ_MAX_COMPLETION_TOKENS must be a whole number; got "${raw}"`);
  return n;
}

function groqMaxRateLimitWaitMs(env: NodeJS.ProcessEnv): number {
  const raw = env['GROQ_MAX_RATE_LIMIT_WAIT_SECONDS']?.trim();
  if (!raw) return DEFAULT_GROQ_MAX_RATE_LIMIT_WAIT_MS;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0)
    throw new InvariantError(`GROQ_MAX_RATE_LIMIT_WAIT_SECONDS must be zero or more; got "${raw}"`);
  return Math.round(n * 1000);
}

/** The gateway as the API and the worker build it, over the given usage store. */
export function createAiGatewayFromEnv(
  store: AiUsageStore,
  env: NodeJS.ProcessEnv = process.env,
): Gateway {
  return new Gateway({
    provider: providerFromEnv(env),
    store,
    prices: priceTableFromEnv(env),
    defaultMonthlyTokens: defaultMonthlyTokensFromEnv(env),
  });
}
