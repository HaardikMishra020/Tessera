import { createTenantContext, InMemoryAiUsageStore } from '@tessera/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Gateway } from '../src/gateway';
import { AnthropicProvider } from '../src/providers/anthropic';
import { GroqProvider } from '../src/providers/groq';
import { buildPdf } from './pdf';

/**
 * Contract tests against the real providers (ADR 0010, item 7). They run only when the provider's
 * key is in the environment and are skipped otherwise, so CI and agents never call a provider.
 * Each makes one small, cheap call and checks the response shape the gateway relies on.
 */
const ctx = createTenantContext({
  tenantId: '00000000-0000-4000-8000-0000000000cc',
  actorType: 'system',
});
const output = z.object({
  items: z.array(z.object({ label: z.string(), amount: z.number(), note: z.string().optional() })),
});
const request = {
  purpose: 'extract_records' as const,
  instruction: 'List every item with its amount. Leave note out unless the document has one.',
  document: { kind: 'pdf' as const, bytes: buildPdf(['Widget 12.50', 'Gadget 3.00']) },
  output,
  effort: 'low' as const,
};

describe.skipIf(!process.env['ANTHROPIC_API_KEY'])('contract: Anthropic', () => {
  it('extracts from a PDF with structured output and reports usage', async () => {
    const store = new InMemoryAiUsageStore();
    const gateway = new Gateway({
      provider: new AnthropicProvider(process.env['AI_MODEL'] || undefined),
      store,
    });
    const result = await gateway.run(ctx, request);
    expect(result.output.items.map((i) => i.label).sort()).toEqual(['Gadget', 'Widget']);
    expect(result.usage.inputTokens).toBeGreaterThan(0);
    expect(store.rows[0]?.outcome).toBe('ok');
  }, 180_000);
});

describe.skipIf(!process.env['GROQ_API_KEY'])('contract: Groq', () => {
  it('extracts from page-marked PDF text with strict output and reports usage', async () => {
    const store = new InMemoryAiUsageStore();
    const gateway = new Gateway({
      provider: new GroqProvider(process.env['GROQ_MODEL'] || undefined),
      store,
    });
    const result = await gateway.run(ctx, request);
    expect(result.output.items.map((i) => i.label).sort()).toEqual(['Gadget', 'Widget']);
    expect(result.pdfText).toEqual({ pageCount: 2, unreadablePages: [] });
    expect(result.usage.inputTokens).toBeGreaterThan(0);
    expect(store.rows[0]?.outcome).toBe('ok');
  }, 120_000);
});
