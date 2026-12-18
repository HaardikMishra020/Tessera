import {
  AiLimitExceeded,
  AiOutputInvalid,
  AiProviderError,
  AiRefusal,
  createTenantContext,
  InMemoryAiUsageStore,
  InvariantError,
  type AiRequest,
} from '@tessera/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AiFixtureMissing } from '../src/providers/fake';
import { fakeFixture, fakeGateway } from '../src/testing';
import { buildPdf } from './pdf';

const TENANT = '00000000-0000-4000-8000-00000000000a';
const ctx = createTenantContext({ tenantId: TENANT, actorType: 'system' });

const output = z.object({
  records: z.array(
    z.object({
      fields: z.object({ label: z.string(), amount: z.number(), note: z.string().optional() }),
      confidence: z.number().min(0).max(1),
    }),
  ),
});
type Output = z.infer<typeof output>;

const request = (over: Partial<AiRequest<Output>> = {}): AiRequest<Output> => ({
  purpose: 'extract_records',
  instruction: 'Each table row is one item.',
  document: { kind: 'text', text: 'Widget 12.50' },
  output,
  ...over,
});
const fixtureInput = (r: AiRequest<Output>) => ({
  purpose: r.purpose,
  instruction: r.instruction,
  context: r.context,
  document: r.document,
});
const good = {
  records: [{ fields: { label: 'Widget', amount: 12.5, note: null }, confidence: 0.9 }],
};
const usage = { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 };

describe('Gateway over the fake provider', () => {
  it('round trips a recorded output, drops strict-mode nulls and records one ok row', async () => {
    const r = request();
    const { gateway, provider, store } = fakeGateway([
      fakeFixture(fixtureInput(r), [{ output: good }], usage),
    ]);
    const result = await gateway.run(ctx, r);
    expect(result.output).toEqual({
      records: [{ fields: { label: 'Widget', amount: 12.5 }, confidence: 0.9 }],
    });
    expect(result).toMatchObject({ provider: 'fake', model: 'recorded-fixtures', attempts: 1 });
    expect(result.usage).toMatchObject({ inputTokens: 1000, outputTokens: 100, costUsd: null });
    // The provider received the strict schema derived from the Zod schema.
    const sent = provider.requests[0]?.jsonSchema as Record<string, unknown>;
    expect(sent['additionalProperties']).toBe(false);
    expect(provider.requests[0]?.effort).toBe('medium');
    const rows = (store as InMemoryAiUsageStore).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      tenantId: TENANT,
      outcome: 'ok',
      purpose: 'extract_records',
      provider: 'fake',
      inputTokens: 1000,
      costUsd: null,
      attempts: 1,
    });
  });

  it('keys fixtures on normalised input: whitespace changes still match, other text does not', async () => {
    const r = request();
    const { gateway } = fakeGateway([fakeFixture(fixtureInput(r), [{ output: good }])]);
    await expect(
      gateway.run(ctx, { ...r, instruction: '  Each table   row is one item.\n' }),
    ).resolves.toBeTruthy();
    await expect(
      gateway.run(ctx, { ...r, instruction: 'Something else entirely.' }),
    ).rejects.toBeInstanceOf(AiFixtureMissing);
  });

  it('retries once with the validation problems and succeeds', async () => {
    const r = request();
    const { gateway, provider, store } = fakeGateway([
      fakeFixture(
        fixtureInput(r),
        [
          { output: { records: [{ fields: { label: 'Widget' }, confidence: 2 }] } },
          { output: good },
        ],
        usage,
      ),
    ]);
    const result = await gateway.run(ctx, r);
    expect(result.attempts).toBe(2);
    expect(result.usage.inputTokens).toBe(2000);
    const retry = provider.requests[1]?.retry;
    expect(retry?.problems.join('\n')).toMatch(/records\.0\.fields\.amount/);
    expect(retry?.problems.join('\n')).toMatch(/records\.0\.confidence/);
    expect((store as InMemoryAiUsageStore).rows.map((x) => [x.outcome, x.attempts])).toEqual([
      ['ok', 2],
    ]);
  });

  it('fails with AiOutputInvalid naming the first problem after the retry', async () => {
    const r = request();
    const { gateway, store } = fakeGateway([
      fakeFixture(fixtureInput(r), [{ text: 'not json' }, { output: { records: 'nope' } }], usage),
    ]);
    const error = await gateway.run(ctx, r).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AiOutputInvalid);
    expect((error as AiOutputInvalid).message).toMatch(/records: /);
    expect((error as AiOutputInvalid).problems[0]?.path).toBe('records');
    const rows = (store as InMemoryAiUsageStore).rows;
    expect(rows.map((x) => x.outcome)).toEqual(['invalid_output']);
    expect(rows[0]?.inputTokens).toBe(2000);
    expect(rows[0]?.detail).toMatch(/records/);
  });

  it('maps a refusal to AiRefusal with its category and records it', async () => {
    const r = request();
    const { gateway, store } = fakeGateway([
      fakeFixture(fixtureInput(r), [{ refusal: { category: 'cyber', explanation: 'no' } }], usage),
    ]);
    const error = await gateway.run(ctx, r).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AiRefusal);
    expect((error as AiRefusal).category).toBe('cyber');
    expect((store as InMemoryAiUsageStore).rows.map((x) => [x.outcome, x.detail])).toEqual([
      ['refused', 'cyber'],
    ]);
  });

  it('refuses before contacting the provider once the monthly limit is reached', async () => {
    const r = request();
    const store = new InMemoryAiUsageStore();
    const { gateway, provider } = fakeGateway(
      [fakeFixture(fixtureInput(r), [{ output: good }], usage)],
      { store, defaultMonthlyTokens: 1500 },
    );
    await gateway.run(ctx, r); // 1100 tokens: still under 1500
    await gateway.run(ctx, r); // 2200: the call was allowed, usage now over the limit
    const error = await gateway.run(ctx, r).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AiLimitExceeded);
    expect(error).toMatchObject({ usedTokens: 2200, limitTokens: 1500 });
    expect(provider.requests).toHaveLength(2);
    expect(store.rows.map((x) => x.outcome)).toEqual(['ok', 'ok', 'limit_exceeded']);
    expect(store.rows[2]).toMatchObject({ inputTokens: 0, outputTokens: 0, attempts: 0 });
  });

  it("a tenant's own limit wins over the platform default", async () => {
    const r = request();
    const store = new InMemoryAiUsageStore();
    store.limits.set(TENANT, 0);
    const { gateway, provider } = fakeGateway([fakeFixture(fixtureInput(r), [{ output: good }])], {
      store,
    });
    await expect(gateway.run(ctx, r)).rejects.toBeInstanceOf(AiLimitExceeded);
    expect(provider.requests).toHaveLength(0);
  });

  it('records a provider error and an unrecorded input as outcome error', async () => {
    const r = request();
    const { gateway, store } = fakeGateway([
      fakeFixture(fixtureInput(r), [{ error: 'The AI provider could not be reached.' }]),
    ]);
    await expect(gateway.run(ctx, r)).rejects.toBeInstanceOf(AiProviderError);
    await expect(gateway.run(ctx, request({ instruction: 'unrecorded' }))).rejects.toBeInstanceOf(
      AiFixtureMissing,
    );
    expect((store as InMemoryAiUsageStore).rows.map((x) => x.outcome)).toEqual(['error', 'error']);
  });

  it('never sends an encrypted secret or a masked value', async () => {
    const { gateway, provider } = fakeGateway();
    await expect(
      gateway.run(ctx, request({ context: 'token enc:v1:abc:def:ghi' })),
    ).rejects.toBeInstanceOf(InvariantError);
    await expect(
      gateway.run(ctx, request({ context: 'password ••••••••' })),
    ).rejects.toBeInstanceOf(InvariantError);
    expect(provider.requests).toHaveLength(0);
  });

  it('sends a PDF as bytes to a provider with native PDF input and keys the fixture on them', async () => {
    const bytes = buildPdf(['Widget 12.50']);
    const r = request({ document: { kind: 'pdf', bytes } });
    const { gateway, provider } = fakeGateway([fakeFixture(fixtureInput(r), [{ output: good }])]);
    const result = await gateway.run(ctx, r);
    expect(result.pdfText).toBeUndefined();
    const doc = provider.requests[0]?.document;
    expect(doc?.kind).toBe('pdf');
    expect(
      doc?.kind === 'pdf' && Buffer.from(doc.base64, 'base64').equals(Buffer.from(bytes)),
    ).toBe(true);
  });

  it('uses the effort per purpose unless the request sets one', async () => {
    const r = request({ purpose: 'generate_config' });
    const { gateway, provider } = fakeGateway([fakeFixture(fixtureInput(r), [{ output: good }])]);
    await gateway.run(ctx, r);
    await gateway.run(ctx, { ...r, effort: 'low' });
    expect(provider.requests.map((p) => p.effort)).toEqual(['high', 'low']);
  });
});
