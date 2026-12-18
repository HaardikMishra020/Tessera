import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Gateway, type ModelProvider, type ProviderRequest } from '@tessera/ai';
import { fakeFixture, fakeGateway } from '@tessera/ai/testing';
import { MemoryObjectStorage } from '@tessera/connector-sdk';
import { InMemoryAiUsageStore, systemContext, type AiGateway } from '@tessera/core';
import { DataSourceRepository, IngestionRepository, PgRecordStore, tenantScope } from '@tessera/db';
import { seed, startTestDatabase, type TestDatabase } from '@tessera/db/testing';
import {
  extractionInstruction,
  writeCandidates,
  type CandidateError,
  type Evidence,
  type StoredAiExtraction,
} from '@tessera/parser-sdk';
import { aiParserSchema, ARCHETYPES, MANUAL_SCHEDULE, type AiParserInput } from '@tessera/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parserFactory } from '../src/parsers';
import {
  markRunFailed,
  ParseJobError,
  processParseJob,
  type ParseDeps,
} from '../src/processors/upload-parse';

/**
 * Spec 03, T3.3 (R3.13 to R3.18): the AI extraction parser over the fake provider and the recorded
 * fixtures of the three demo statements.
 */

const ROOT = resolve(import.meta.dirname, '../../..');
const PDF_DIR = resolve(ROOT, 'fixtures/demo/pdf');
const DEMO_PARSER = aiParserSchema.parse(
  JSON.parse(readFileSync(resolve(PDF_DIR, 'ai-parser.json'), 'utf8')),
);
const PARTIES = JSON.parse(readFileSync(resolve(ROOT, 'fixtures/demo/parties.json'), 'utf8')) as {
  identifier: string;
  name: string;
}[];
const pdf = (file: string): Uint8Array => new Uint8Array(readFileSync(resolve(PDF_DIR, file)));

let tdb: TestDatabase;
let tenantId: string;
let otherTenantId: string;
let partyTypeId: string;
let targetTypeId: string;
const storage = new MemoryObjectStorage();

function ctxOf(id: string = tenantId) {
  return systemContext(id, []);
}

async function insertType(tenant: string, key: 'party' | 'transaction'): Promise<string> {
  const a = ARCHETYPES[key];
  const definition = {
    key: a.key,
    name: a.name,
    description: a.description,
    archetype: a.key,
    fields: a.fields,
    naturalKey: a.naturalKey,
    ...(a.timeField ? { timeField: a.timeField } : {}),
  };
  const [row] = await tdb.admin<
    { id: string }[]
  >`INSERT INTO entity_types (tenant_id, key, name, definition) VALUES (${tenant}, ${a.key}, ${a.name}, ${tdb.admin.json(definition)}) RETURNING id`;
  return row?.id ?? '';
}

/** A PDF source with an AI parser targeting the second entity type. */
async function newSource(definition: AiParserInput = DEMO_PARSER): Promise<string> {
  return tenantScope(tdb.app.db, ctxOf(), async (tx) => {
    const source = await new DataSourceRepository(tx, tenantId).insert({
      connectorType: 'pdf',
      name: `Documents ${Math.random().toString(36).slice(2, 8)}`,
      stream: 'default',
      config: {},
      schedule: MANUAL_SCHEDULE,
    });
    await new IngestionRepository(tx, tenantId).insertParser({
      kind: 'ai',
      entityTypeId: targetTypeId,
      sourceId: source.id,
      definition: aiParserSchema.parse(definition),
    });
    return source.id;
  });
}

/** An upload run with one raw record per file, stored as `POST /sources/:id/files` stores it. */
async function upload(
  sourceId: string,
  files: { name: string; bytes: Uint8Array }[],
): Promise<{ runId: string; rawIds: string[] }> {
  return tenantScope(tdb.app.db, ctxOf(), async (tx) => {
    const repo = new IngestionRepository(tx, tenantId);
    const run = await repo.startRun(sourceId, 'upload', {});
    for (const [i, f] of files.entries()) {
      const storageKey = `tenants/${tenantId}/sources/${sourceId}/files/${run.id}-${i}.pdf`;
      await storage.put(storageKey, f.bytes, 'application/pdf');
      await repo.insertRawRecords(sourceId, run.id, [
        {
          externalId: f.name,
          contentHash: `${run.id}:${i}`,
          payload: {
            fileName: f.name,
            contentType: 'application/pdf',
            size: f.bytes.byteLength,
            storageKey,
          },
          storageKey,
        },
      ]);
    }
    return { runId: run.id, rawIds: (await repo.rawRecordsOfRun(run.id)).map((r) => r.id) };
  });
}

async function replayRun(sourceId: string, sourceRunId: string): Promise<string> {
  return tenantScope(
    tdb.app.db,
    ctxOf(),
    async (tx) =>
      (
        await new IngestionRepository(tx, tenantId).startRun(sourceId, 'replay', {
          replays: sourceRunId,
        })
      ).id,
  );
}

function depsWith(gateway: AiGateway): ParseDeps {
  return { db: tdb.app.db, parserFactory, ai: { gateway, documents: storage } };
}

/** Run the job like the worker does: a failure is recorded on the run outside the transaction. */
async function runJob(
  job: Parameters<typeof processParseJob>[0],
  deps: ParseDeps,
): ReturnType<typeof processParseJob> {
  try {
    return await processParseJob(job, deps);
  } catch (e) {
    if (e instanceof ParseJobError) await markRunFailed(deps.db, job.tenantId, e.runId, e.message);
    throw e;
  }
}

async function runRow(runId: string) {
  const [row] = await tdb.admin<
    {
      status: string;
      written: number;
      merged: number;
      rejected: number;
      error: string | null;
      metadata: {
        queued?: number;
        reviewItemsCreated?: number;
        aiExtractions?: Record<string, StoredAiExtraction>;
        ai?: { calls: number; reused: number; provider: string; candidates: number };
      };
    }[]
  >`SELECT status, written, merged, rejected, error, metadata FROM connector_runs WHERE id = ${runId}`;
  if (!row) throw new Error(`run ${runId} missing`);
  return row;
}

interface ReviewItem {
  id: string;
  run_id: string | null;
  source_id: string;
  raw_record_id: string;
  candidate_index: number;
  entity_type_id: string;
  parser_id: string | null;
  parser_version: number;
  values: Record<string, unknown>;
  confidence: number;
  evidence: Evidence[];
  page: number | null;
  reason: string;
  reason_text: string;
  errors: CandidateError[];
  status: string;
}

/** The review items queued for these raw records (T3.4), in extraction order. */
async function reviewItemsOf(rawIds: readonly string[]): Promise<ReviewItem[]> {
  if (rawIds.length === 0) return [];
  return tdb.admin<ReviewItem[]>`
    SELECT id, run_id, source_id, raw_record_id, candidate_index, entity_type_id, parser_id,
           parser_version, "values", confidence, evidence, page, reason, reason_text, errors, status
    FROM review_items WHERE raw_record_id IN ${tdb.admin(rawIds)}
    ORDER BY parser_version, raw_record_id, candidate_index`;
}

async function queuedEvents(): Promise<number> {
  const [row] = await tdb.admin<{ n: number }[]>`
    SELECT count(*)::int AS n FROM event_outbox WHERE type = 'review.item_queued'`;
  return row?.n ?? 0;
}

async function recordsOf(sourceRawIds: readonly string[]) {
  if (sourceRawIds.length === 0) return [];
  return tdb.admin<
    { data: Record<string, unknown>; confidence: number; parser_id: string | null }[]
  >`SELECT r.data, r.confidence, rs.parser_id FROM records r JOIN record_sources rs ON rs.record_id = r.id
    WHERE rs.raw_record_id IN ${tdb.admin(sourceRawIds)} ORDER BY r.data->>'reference'`;
}

async function healthOf(sourceId: string): Promise<string | undefined> {
  const [row] = await tdb.admin<
    { health: string }[]
  >`SELECT health FROM data_sources WHERE id = ${sourceId}`;
  return row?.health;
}

beforeAll(async () => {
  tdb = await startTestDatabase();
  const seeded = await seed(tdb.admin, tdb.app.db, {
    platformAdminEmail: 'a@t.local',
    platformAdminPassword: 'admin-local-password',
    tenantUserPassword: 'tenant-local-password',
  });
  tenantId = seeded.tenants[0]?.id ?? '';
  otherTenantId = seeded.tenants[1]?.id ?? '';
  partyTypeId = await insertType(tenantId, 'party');
  targetTypeId = await insertType(tenantId, 'transaction');
  // The counterparties the statements name, so their references resolve (R3.15).
  await tenantScope(tdb.app.db, ctxOf(), (tx) =>
    writeCandidates(
      PARTIES.map((p) => ({
        entityTypeId: partyTypeId,
        data: { identifier: p.identifier, name: p.name },
        confidence: 1,
        rawRecordId: null,
      })),
      new PgRecordStore(tx, tenantId),
    ),
  );
});
afterAll(async () => {
  await tdb?.stop();
});

describe('AI extraction parser (T3.3)', () => {
  let demoSourceId: string;
  let demoUpload: { runId: string; rawIds: string[] };
  const usage = new InMemoryAiUsageStore();
  const demo = fakeGateway([], { includeRecorded: true, store: usage });

  it('extracts the one-page statement: eight records with confidence, lineage and evidence', async () => {
    demoSourceId = await newSource();
    demoUpload = await upload(demoSourceId, [
      { name: 'statement-2026-11.pdf', bytes: pdf('statement-2026-11.pdf') },
    ]);
    const result = await runJob({ tenantId, runId: demoUpload.runId }, depsWith(demo.gateway));
    expect(result).toMatchObject({ rawRecords: 1, created: 8, merged: 0, rejected: 0, queued: 0 });
    expect(demo.provider.requests).toHaveLength(1);
    expect(demo.provider.requests[0]?.instruction).toBe(extractionInstruction(DEMO_PARSER));

    const records = await recordsOf(demoUpload.rawIds);
    expect(records.map((r) => r.data['reference'])).toEqual(
      Array.from({ length: 8 }, (_, i) => `ST-${1101 + i}`),
    );
    expect(records.every((r) => Math.abs(r.confidence - 0.97) < 1e-6)).toBe(true);
    expect(records.every((r) => r.parser_id !== null)).toBe(true);
    const first = records[0]?.data;
    expect(first?.['amount']).toMatchObject({ currency: 'GBP' });
    expect(typeof first?.['counterparty']).toBe('string'); // resolved to a party record id
    expect(first?.['counterparty']).toMatch(/^[0-9a-f-]{36}$/);

    const run = await runRow(demoUpload.runId);
    expect(run).toMatchObject({ status: 'succeeded', written: 8, rejected: 0 });
    expect(run.metadata.queued).toBe(0);
    expect(run.metadata.ai).toMatchObject({ calls: 1, reused: 0, provider: 'fake', candidates: 8 });
    const stored = run.metadata.aiExtractions?.[demoUpload.rawIds[0] ?? ''];
    expect(stored?.output.records).toHaveLength(8);
    expect(stored?.output.records[0]?.evidence).toContainEqual({
      field: 'reference',
      page: 1,
      text: 'ST-1101',
    });
    expect(await healthOf(demoSourceId)).toBe('healthy');
    // One usage row per call (T3.1), recorded with the run it served.
    expect(usage.rows).toHaveLength(1);
    expect(usage.rows[0]).toMatchObject({
      purpose: 'extract_records',
      outcome: 'ok',
      runId: demoUpload.runId,
      tenantId,
    });
  });

  it('extracts the two-page statement, with evidence on page two for the continued rows', async () => {
    const sourceId = await newSource();
    const up = await upload(sourceId, [
      { name: 'statement-2026-10.pdf', bytes: pdf('statement-2026-10.pdf') },
    ]);
    const result = await runJob({ tenantId, runId: up.runId }, depsWith(demo.gateway));
    expect(result).toMatchObject({ created: 40, queued: 0 });
    const run = await runRow(up.runId);
    const records = run.metadata.aiExtractions?.[up.rawIds[0] ?? '']?.output.records ?? [];
    const pages = records.map((r) => r.evidence[0]?.page);
    expect(pages.filter((p) => p === 1)).toHaveLength(34);
    expect(pages.filter((p) => p === 2)).toHaveLength(6);
    const stored = await recordsOf(up.rawIds);
    expect(stored.every((r) => (r.data['amount'] as { currency: string }).currency === 'EUR')).toBe(
      true,
    );
  });

  let scannedSourceId: string;
  let scannedUpload: { runId: string; rawIds: string[] };

  it('holds the smudged amount of the scanned statement for review (below the threshold)', async () => {
    scannedSourceId = await newSource();
    scannedUpload = await upload(scannedSourceId, [
      { name: 'statement-2026-09-scanned.pdf', bytes: pdf('statement-2026-09-scanned.pdf') },
    ]);
    const result = await runJob({ tenantId, runId: scannedUpload.runId }, depsWith(demo.gateway));
    expect(result).toMatchObject({ created: 5, queued: 1, rejected: 0 });
    const written = await recordsOf(scannedUpload.rawIds);
    expect(written.map((r) => r.data['reference'])).not.toContain('ST-904');

    const run = await runRow(scannedUpload.runId);
    expect(run.metadata.queued).toBe(1);
    expect(run.metadata.reviewItemsCreated).toBe(1);
    // T3.4: the held candidate is a review item, queued in the parse's own transaction.
    const items = await reviewItemsOf(scannedUpload.rawIds);
    expect(items).toHaveLength(1);
    const [held] = items;
    expect(held).toMatchObject({
      run_id: scannedUpload.runId,
      source_id: scannedSourceId,
      raw_record_id: scannedUpload.rawIds[0],
      candidate_index: 3,
      entity_type_id: targetTypeId,
      parser_version: 1,
      page: 1,
      reason: 'below_threshold',
      errors: [],
      status: 'pending',
    });
    expect(held?.confidence).toBeCloseTo(0.55, 6);
    expect(held?.parser_id).not.toBeNull();
    expect(held?.values).toMatchObject({ reference: 'ST-904' });
    expect(held?.evidence.find((e) => e.field === 'amount')?.page).toBe(1);
    expect(held?.reason_text).toMatch(/below the parser's threshold of 0\.8/);
  });

  it('replays with the same parser version without calling the model again (R3.18)', async () => {
    const before = demo.provider.requests.length;
    const eventsBefore = await queuedEvents();
    const replayId = await replayRun(scannedSourceId, scannedUpload.runId);
    const result = await runJob(
      { tenantId, runId: replayId, sourceRunId: scannedUpload.runId },
      depsWith(demo.gateway),
    );
    expect(demo.provider.requests.length).toBe(before);
    expect(result).toMatchObject({ created: 0, merged: 5, queued: 1 });
    const run = await runRow(replayId);
    expect(run.metadata.ai).toMatchObject({ calls: 0, reused: 1 });
    expect(run.metadata.aiExtractions).toEqual({});
    // The same candidate is held again, but the pending item is not duplicated (T3.4).
    expect(run.metadata.queued).toBe(1);
    expect(run.metadata.reviewItemsCreated).toBe(0);
    const items = await reviewItemsOf(scannedUpload.rawIds);
    expect(items).toHaveLength(1);
    expect(items[0]?.run_id).toBe(scannedUpload.runId);
    expect(await queuedEvents()).toBe(eventsBefore);
  });

  it('a new parser version calls the model again and applies its threshold', async () => {
    await tenantScope(tdb.app.db, ctxOf(), async (tx) => {
      const repo = new IngestionRepository(tx, tenantId);
      const parser = await repo.activeParserFor(scannedSourceId);
      await repo.updateParser(parser?.id ?? '', parser?.version ?? 1, {
        ...DEMO_PARSER,
        confidenceThreshold: 0.5,
      });
    });
    const before = demo.provider.requests.length;
    const replayId = await replayRun(scannedSourceId, scannedUpload.runId);
    const result = await runJob(
      { tenantId, runId: replayId, sourceRunId: scannedUpload.runId },
      depsWith(demo.gateway),
    );
    expect(demo.provider.requests.length).toBe(before + 1);
    expect(result).toMatchObject({ created: 1, merged: 5, queued: 0 });
    const run = await runRow(replayId);
    expect(run.metadata.ai).toMatchObject({ calls: 1, reused: 0 });
    const extraction = run.metadata.aiExtractions?.[scannedUpload.rawIds[0] ?? ''];
    expect(extraction).toMatchObject({ parserVersion: 2 });
  });

  it('holds a candidate that fails reference resolution instead of rejecting it (R3.16)', async () => {
    const bytes = new TextEncoder().encode('%PDF-1.7 unknown counterparty');
    const gateway = fakeGateway([
      fakeFixture(
        {
          purpose: 'extract_records',
          instruction: extractionInstruction(DEMO_PARSER),
          document: { kind: 'pdf', bytes },
        },
        [
          {
            output: {
              records: [
                {
                  fields: {
                    reference: 'ST-7001',
                    occurred_at: '2026-11-02',
                    amount: { amount: '10.00', currency: 'GBP' },
                    counterparty: 'Nobody Plc',
                  },
                  confidence: 0.95,
                  evidence: [{ field: 'reference', page: 1, text: 'ST-7001' }],
                },
              ],
            },
          },
        ],
      ),
    ]);
    const sourceId = await newSource();
    const up = await upload(sourceId, [{ name: 'unknown.pdf', bytes }]);
    const result = await runJob({ tenantId, runId: up.runId }, depsWith(gateway.gateway));
    expect(result).toMatchObject({ created: 0, queued: 1, rejected: 0 });
    const [item] = await reviewItemsOf(up.rawIds);
    expect(item).toMatchObject({
      reason: 'invalid',
      status: 'pending',
      values: { reference: 'ST-7001', counterparty: 'Nobody Plc' },
      errors: [{ field: 'counterparty', message: 'no party record with natural key "Nobody Plc"' }],
    });
    const [rejected] = await tdb.admin<
      { n: number }[]
    >`SELECT count(*)::int AS n FROM rejected_records WHERE raw_record_id = ${up.rawIds[0] ?? ''}`;
    expect(rejected?.n).toBe(0);
    expect(await healthOf(sourceId)).toBe('healthy');
  });

  it('queues every candidate of a scanned document under a text-only provider (R3.8b)', async () => {
    // A provider without native PDF input gets page-marked text; the scanned page has none, so
    // the gateway reports it unreadable and every candidate of the document waits for review.
    const recorded = JSON.parse(
      readFileSync(
        resolve(ROOT, 'packages/ai/fixtures/demo-statement-2026-09-scanned.json'),
        'utf8',
      ),
    ) as { responses: { output: unknown }[] };
    const requests: ProviderRequest[] = [];
    const textOnly: ModelProvider = {
      name: 'fake',
      model: 'text-only',
      capabilities: { nativePdf: false, strictSchema: true, vision: false },
      async complete(request) {
        requests.push(request);
        return {
          kind: 'output',
          text: JSON.stringify(recorded.responses[0]?.output),
          model: 'text-only',
          stopReason: 'end_turn',
          usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
        };
      },
    };
    const gateway = new Gateway({ provider: textOnly, store: new InMemoryAiUsageStore() });
    const sourceId = await newSource();
    const up = await upload(sourceId, [
      { name: 'statement-2026-09-scanned.pdf', bytes: pdf('statement-2026-09-scanned.pdf') },
    ]);
    const result = await runJob({ tenantId, runId: up.runId }, depsWith(gateway));
    expect(requests[0]?.document?.kind).toBe('text');
    expect(result).toMatchObject({ created: 0, queued: 6 });
    const items = await reviewItemsOf(up.rawIds);
    expect(items).toHaveLength(6);
    expect(items.every((i) => i.reason === 'unreadable_pages' && i.status === 'pending')).toBe(
      true,
    );
    expect(items[0]?.reason_text).toMatch(/this AI provider cannot read scanned pages/);
    expect(items.map((i) => i.candidate_index)).toEqual([0, 1, 2, 3, 4, 5]);
    expect((await runRow(up.runId)).metadata).toMatchObject({ queued: 6, reviewItemsCreated: 6 });
  });

  it('fails the run with a readable reason when the model refuses, writing nothing', async () => {
    const good = pdf('statement-2026-11.pdf');
    const refused = new TextEncoder().encode('%PDF-1.7 refused');
    const definition = { ...DEMO_PARSER };
    const gateway = fakeGateway(
      [
        fakeFixture(
          {
            purpose: 'extract_records',
            instruction: extractionInstruction(definition),
            document: { kind: 'pdf', bytes: refused },
          },
          [{ refusal: { category: 'cyber' } }],
        ),
      ],
      { includeRecorded: true },
    );
    const sourceId = await newSource(definition);
    // The first document extracts fine; the second is refused: neither reaches the record store.
    const up = await upload(sourceId, [
      { name: 'good.pdf', bytes: good },
      { name: 'refused.pdf', bytes: refused },
    ]);
    await expect(runJob({ tenantId, runId: up.runId }, depsWith(gateway.gateway))).rejects.toThrow(
      /refused\.pdf: The AI model declined the request \(category: cyber\)/,
    );
    const run = await runRow(up.runId);
    expect(run.status).toBe('failed');
    expect(run.error).toMatch(/^refused\.pdf: The AI model declined/);
    expect(await recordsOf(up.rawIds)).toHaveLength(0);
    expect(await reviewItemsOf(up.rawIds)).toEqual([]);
    expect(await healthOf(sourceId)).toBe('failing');
  });

  it('fails the run when the output stays invalid after the retry', async () => {
    const bytes = new TextEncoder().encode('%PDF-1.7 invalid output');
    const gateway = fakeGateway([
      fakeFixture(
        {
          purpose: 'extract_records',
          instruction: extractionInstruction(DEMO_PARSER),
          document: { kind: 'pdf', bytes },
        },
        [{ output: { records: [{ fields: {}, confidence: 7, evidence: [] }] } }],
      ),
    ]);
    const sourceId = await newSource();
    const up = await upload(sourceId, [{ name: 'garbled.pdf', bytes }]);
    await expect(runJob({ tenantId, runId: up.runId }, depsWith(gateway.gateway))).rejects.toThrow(
      /garbled\.pdf: The AI output did not match the expected schema: records\.0\.confidence/,
    );
    expect(gateway.provider.requests).toHaveLength(2);
    expect((await runRow(up.runId)).status).toBe('failed');
  });

  it('fails clearly when the worker has no AI gateway', async () => {
    const sourceId = await newSource();
    const up = await upload(sourceId, [{ name: 'x.pdf', bytes: pdf('statement-2026-11.pdf') }]);
    await expect(
      runJob({ tenantId, runId: up.runId }, { db: tdb.app.db, parserFactory }),
    ).rejects.toThrow(/no AI gateway configured/);
  });

  it('stored extractions are invisible to another tenant (isolation)', async () => {
    const rawId = demoUpload.rawIds[0] ?? '';
    const parser = await tenantScope(tdb.app.db, ctxOf(), (tx) =>
      new IngestionRepository(tx, tenantId).activeParserFor(demoSourceId),
    );
    const own = await tenantScope(tdb.app.db, ctxOf(), (tx) =>
      new IngestionRepository(tx, tenantId).storedAiExtractions(
        demoSourceId,
        [rawId],
        parser?.id ?? '',
        parser?.version ?? 1,
      ),
    );
    expect(own.size).toBe(1);
    const other = await tenantScope(tdb.app.db, ctxOf(otherTenantId), (tx) =>
      new IngestionRepository(tx, otherTenantId).storedAiExtractions(
        demoSourceId,
        [rawId],
        parser?.id ?? '',
        parser?.version ?? 1,
      ),
    );
    expect(other.size).toBe(0);
  });
});
