import { createTenantContext } from '@tessera/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { providerFromEnv } from '../src/factory';
import { DEFAULT_FIXTURES_DIR, loadFixtures } from '../src/providers/fake';
import { fakeFixture, fakeGateway } from '../src/testing';

const ctx = createTenantContext({
  tenantId: '00000000-0000-4000-8000-00000000000d',
  actorType: 'system',
});
const request = {
  purpose: 'suggest_mapping' as const,
  instruction: 'Example fixture: map each column name to a field key.',
  context: 'Columns: Label, Amount',
  output: z.object({ pairs: z.array(z.object({ column: z.string(), field: z.string() })) }),
};

describe('recorded fixtures in packages/ai/fixtures', () => {
  it('every file parses as a fixture', () => {
    expect(loadFixtures(DEFAULT_FIXTURES_DIR).length).toBeGreaterThan(0);
  });

  it('answers a recorded input through the testing helper and through AI_PROVIDER=fake', async () => {
    const { gateway } = fakeGateway([], { includeRecorded: true });
    const result = await gateway.run(ctx, request);
    expect(result.output.pairs.map((p) => p.field)).toEqual(['label', 'amount']);
    expect(result.usage.inputTokens).toBe(120);

    const fromEnv = providerFromEnv({ AI_PROVIDER: 'fake' });
    const response = await fromEnv.complete({
      purpose: request.purpose,
      system: '',
      instruction: request.instruction,
      context: request.context,
      jsonSchema: {},
      schemaName: 'pairs',
      effort: 'medium',
      attempt: 0,
    });
    expect(response.kind).toBe('output');
  });
});

describe('fixtures matched on the instruction only', () => {
  it('answer any context, and a full-input fixture wins over them', async () => {
    const loose = fakeFixture(
      { purpose: 'generate_config', instruction: 'Propose a thing.' },
      [{ output: { pairs: [{ column: 'any', field: 'context' }] } }],
      undefined,
      { match: 'instruction' },
    );
    const exact = fakeFixture(
      { purpose: 'generate_config', instruction: 'Propose a thing.', context: 'exact' },
      [{ output: { pairs: [{ column: 'exact', field: 'context' }] } }],
    );
    const { gateway } = fakeGateway([loose, exact]);
    const run = (context: string) =>
      gateway.run(ctx, {
        ...request,
        purpose: 'generate_config',
        instruction: 'Propose a thing.',
        context,
      });
    expect((await run('whatever the tenant has today')).output.pairs[0]?.column).toBe('any');
    expect((await run('exact')).output.pairs[0]?.column).toBe('exact');
    await expect(
      gateway.run(ctx, { ...request, purpose: 'generate_config', instruction: 'Something else.' }),
    ).rejects.toThrow(/No recorded AI fixture/);
  });
});
