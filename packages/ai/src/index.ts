/**
 * @tessera/ai: the AI gateway (Spec 03 T3.1, ADR 0010). The only package that imports a model
 * provider SDK; feature code depends on the `AiGateway` interface from @tessera/core and receives
 * this implementation through dependency injection.
 */
export { Gateway, MAX_PDF_BYTES, SYSTEM_PROMPT, isRetryable, type GatewayOptions } from './gateway';
export { createAiGatewayFromEnv, providerFromEnv } from './factory';
export {
  DEFAULT_MONTHLY_TOKENS,
  defaultMonthlyTokensFromEnv,
  isOverLimit,
  limitFor,
} from './limits';
export {
  DEFAULT_PRICES,
  costUsd,
  priceTableFromEnv,
  type ModelPrice,
  type PriceTable,
} from './prices';
export { extractPdfText, pageMarkedText, type PdfText } from './pdf-text';
export { dropNulls, toStrictJsonSchema, type JsonSchema } from './strict-schema';
export {
  ANTHROPIC_FALLBACK_BETA,
  AnthropicProvider,
  DEFAULT_ANTHROPIC_MODEL,
  type AnthropicClientLike,
} from './providers/anthropic';
export {
  DEFAULT_GROQ_MODEL,
  GROQ_STRICT_MODELS,
  GroqProvider,
  type GroqClientLike,
} from './providers/groq';
export {
  AiFixtureMissing,
  DEFAULT_FIXTURES_DIR,
  FakeProvider,
  fixtureKey,
  loadFixtures,
  type AiFixture,
  type FakeResponse,
  type FixtureInput,
} from './providers/fake';
export type {
  ModelProvider,
  ProviderCapabilities,
  ProviderDocument,
  ProviderRequest,
  ProviderResponse,
  ProviderUsage,
} from './providers/types';
