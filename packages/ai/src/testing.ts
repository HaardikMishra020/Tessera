import { InMemoryAiUsageStore, type AiUsageStore } from '@tessera/core';
import { Gateway } from './gateway';
import {
  DEFAULT_FIXTURES_DIR,
  FakeProvider,
  fixtureKey,
  loadFixtures,
  type AiFixture,
  type FakeResponse,
  type FixtureInput,
} from './providers/fake';
import type { ProviderUsage } from './providers/types';

/**
 * Helpers for tests in other packages (R3.8). A test builds a fixture from the same input it will
 * send, registers it, and gets a gateway that never contacts a provider:
 *
 *   const ai = fakeGateway([fakeFixture({ purpose: 'extract_records', instruction, document }, [{ output }])]);
 *   const result = await ai.gateway.run(ctx, { purpose: 'extract_records', instruction, document, output: schema });
 */
export function fakeFixture(
  input: FixtureInput,
  responses: FakeResponse[],
  usage?: Partial<ProviderUsage>,
  options: { match?: 'input' | 'instruction' } = {},
): AiFixture {
  const byInstruction = options.match === 'instruction';
  return {
    purpose: input.purpose,
    key: byInstruction
      ? fixtureKey({ purpose: input.purpose, instruction: input.instruction })
      : fixtureKey(input),
    responses,
    ...(usage ? { usage } : {}),
    ...(byInstruction ? { match: 'instruction' as const } : {}),
  };
}

export interface FakeGateway {
  gateway: Gateway;
  provider: FakeProvider;
  /** The store the gateway writes to: the in-memory one unless the caller passed its own. */
  store: AiUsageStore;
}

/**
 * A gateway over the fake provider with the given fixtures; `includeRecorded` also loads the
 * recorded fixtures in packages/ai/fixtures (the demo PDFs' extractions, T3.3 onwards).
 */
export function fakeGateway(
  fixtures: readonly AiFixture[] = [],
  options: { store?: AiUsageStore; includeRecorded?: boolean; defaultMonthlyTokens?: number } = {},
): FakeGateway {
  const provider = new FakeProvider([
    ...(options.includeRecorded ? loadFixtures(DEFAULT_FIXTURES_DIR) : []),
    ...fixtures,
  ]);
  const store = options.store ?? new InMemoryAiUsageStore();
  const gateway = new Gateway({
    provider,
    store,
    ...(options.defaultMonthlyTokens !== undefined
      ? { defaultMonthlyTokens: options.defaultMonthlyTokens }
      : {}),
  });
  return { gateway, provider, store };
}

export { fixtureKey, FakeProvider, type AiFixture, type FakeResponse, type FixtureInput };
