import { createTenantContext, type AiUsageEntry } from '@tessera/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AiUsageRepository, monthStartUtc, PgAiUsageStore } from '../src/repositories/ai-usage';
import { aiUsage } from '../src/schema';
import { tenantScope } from '../src/tenant-scope';
import { expectDbError, startTestDatabase, type TestDatabase } from '../src/testing';

/** Isolation test for ai_usage (migration 0010) and the gateway's Postgres usage store. */
let tdb: TestDatabase;
let tenantA: string;
let tenantB: string;

const entry = (over: Partial<AiUsageEntry> = {}): AiUsageEntry => ({
  purpose: 'extract_records',
  provider: 'anthropic',
  model: 'claude-opus-5-5',
  inputTokens: 1000,
  outputTokens: 200,
  cacheReadTokens: 50,
  cacheWriteTokens: 10,
  costUsd: 0.008062,
  durationMs: 1234,
  attempts: 1,
  outcome: 'ok',
  detail: null,
  runId: null,
  ...over,
});

beforeAll(async () => {
  tdb = await startTestDatabase();
  const t = await tdb.admin<{ id: string; slug: string }[]>`
    INSERT INTO tenants (slug, name, settings)
    VALUES ('a', 'A', '{"ai": {"monthlyTokenLimit": 5000}}'::jsonb), ('b', 'B', '{}'::jsonb)
    RETURNING id, slug`;
  tenantA = t.find((r) => r.slug === 'a')?.id ?? '';
  tenantB = t.find((r) => r.slug === 'b')?.id ?? '';
});
afterAll(async () => {
  await tdb?.stop();
});

describe('ai_usage isolation', () => {
  it('each tenant sees only its own usage rows and totals', async () => {
    const store = new PgAiUsageStore(tdb.app.db);
    const ctxA = createTenantContext({ tenantId: tenantA, actorType: 'system' });
    const ctxB = createTenantContext({ tenantId: tenantB, actorType: 'system' });
    await store.record(ctxA, entry());
    await store.record(ctxA, entry({ outcome: 'refused', detail: 'cyber', costUsd: null }));
    await store.record(
      ctxB,
      entry({ provider: 'groq', model: 'openai/gpt-oss-120b', costUsd: null }),
    );

    expect(await store.monthToDate(ctxA)).toEqual({ usedTokens: 2520, tenantLimit: 5000 });
    expect(await store.monthToDate(ctxB)).toEqual({ usedTokens: 1260, tenantLimit: null });

    const now = new Date();
    const range = { from: monthStartUtc(now), to: new Date(now.getTime() + 60_000) };
    const rowsA = await tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) =>
      new AiUsageRepository(tx, tenantA).list(range),
    );
    expect(rowsA).toHaveLength(2);
    expect(rowsA.every((r) => r.tenantId === tenantA)).toBe(true);
    expect(rowsA.map((r) => r.costUsd).sort()).toEqual([0.008062, null].sort());
    const rowsB = await tenantScope(tdb.app.db, { tenantId: tenantB }, (tx) =>
      new AiUsageRepository(tx, tenantB).list(range),
    );
    expect(rowsB.map((r) => r.provider)).toEqual(['groq']);
  });

  it('refuses a row written for another tenant', async () => {
    await expectDbError(
      tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) =>
        tx.insert(aiUsage).values({
          tenantId: tenantB,
          purpose: 'extract_records',
          provider: 'fake',
          model: 'recorded-fixtures',
          durationMs: 1,
          outcome: 'ok',
        }),
      ),
      /row-level security/,
    );
  });

  it('the application role cannot rewrite or delete usage history', async () => {
    await expectDbError(
      tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) =>
        tx.update(aiUsage).set({ inputTokens: 0 }),
      ),
      /permission denied/,
    );
    await expectDbError(
      tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) => tx.delete(aiUsage)),
      /permission denied/,
    );
  });

  it('does not count last month towards the month-to-date total', async () => {
    const lastMonth = new Date(monthStartUtc(new Date()).getTime() - 24 * 3600 * 1000);
    await tdb.admin`
      INSERT INTO ai_usage (tenant_id, purpose, provider, model, input_tokens, duration_ms, outcome, created_at)
      VALUES (${tenantB}, 'generate_config', 'anthropic', 'claude-opus-5-5', 99999, 1, 'ok', ${lastMonth})`;
    const store = new PgAiUsageStore(tdb.app.db);
    const ctxB = createTenantContext({ tenantId: tenantB, actorType: 'system' });
    expect((await store.monthToDate(ctxB)).usedTokens).toBe(1260);
  });

  it('reads the flat setting key and ignores a malformed limit', async () => {
    await tdb.admin`UPDATE tenants SET settings = '{"ai.monthlyTokenLimit": 42}'::jsonb WHERE id = ${tenantB}`;
    const store = new PgAiUsageStore(tdb.app.db);
    const ctxB = createTenantContext({ tenantId: tenantB, actorType: 'system' });
    expect((await store.monthToDate(ctxB)).tenantLimit).toBe(42);
    await tdb.admin`UPDATE tenants SET settings = '{"ai": {"monthlyTokenLimit": "lots"}}'::jsonb WHERE id = ${tenantB}`;
    expect((await store.monthToDate(ctxB)).tenantLimit).toBeNull();
  });
});
