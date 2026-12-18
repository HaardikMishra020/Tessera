import { createTenantContext } from '@tessera/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { providerFromEnv } from '../src/factory';
import { DEFAULT_FIXTURES_DIR, loadFixtures } from '../src/providers/fake';
import { fakeGateway } from '../src/testing';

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
