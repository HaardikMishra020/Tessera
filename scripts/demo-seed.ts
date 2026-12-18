import { resolve } from 'node:path';
import { createAiGatewayFromEnv, providerFromEnv } from '@tessera/ai';
import { S3ObjectStorage, s3OptionsFromEnv } from '@tessera/connector-sdk';
import { SecretBox } from '@tessera/core';
import {
  createDatabase,
  PgAiUsageStore,
  seedDemo,
  type ConnectorRunner,
  type DemoSeedResult,
  type ParseRunner,
} from '@tessera/db';
import { loadDemoFixtures, startDemoServer, type DemoServer } from '@tessera/demo-server';
import { validateWidget } from '@tessera/widgets/schemas';
import { Redis } from 'ioredis';
import { loadConnectorRegistry } from '../apps/worker/src/connectors';
import { parserFactory } from '../apps/worker/src/parsers';
import {
  ConnectorRunError,
  markConnectorRunFailed,
  processConnectorRun,
} from '../apps/worker/src/processors/connector-run';
import { bumpRecordVersions } from '../apps/worker/src/processors/result-cache';
import { processParseJob } from '../apps/worker/src/processors/upload-parse';

/**
 * `pnpm demo:seed` (Spec 02, R2.18, R2.19): builds the `demo` tenant on the local database with
 * `seedDemo` from @tessera/db. Idempotent: run it again at any time. The parse step and the
 * connector runs are the worker's own `processParseJob` and `processConnectorRun`, run here
 * synchronously; this script lives at the repository root because it is the one place that may
 * import both a package and an app.
 *
 * The REST stand-in must answer for the `Movements API` and `Parties API` sources to run. When
 * nothing listens on DEMO_SERVER_PORT (the usual case under `pnpm demo`, which seeds before it
 * starts the apps), the script serves the fixtures itself for the duration of the seed, without
 * mutation, and stops again.
 *
 * The PDF source (Spec 03, R3.26) is parsed with the provider `AI_PROVIDER` names, through the
 * same gateway the worker builds (usage rows included): `fake` answers from the recorded fixtures,
 * `anthropic` and `groq` call the model. A provider that cannot run (Groq without
 * `GROQ_API_KEY`, or a failed call such as Anthropic without credentials) skips only the parse,
 * with a message; the rest of the demo is seeded and the next seed retries the parse.
 */
const root = resolve(import.meta.dirname, '..');
const log = (line: string): void => console.log(`[demo:seed] ${line}`);

function required(key: string): string {
  const value = process.env[key];
  if (!value) {
    console.error(`[demo:seed] ${key} is required (copy .env.example to .env)`);
    process.exit(1);
  }
  return value;
}

const demoServerPort = Number(process.env['DEMO_SERVER_PORT'] ?? 4500);
const sheetUrl = process.env['DEMO_SHEET_URL'];
const demoServerUrl = `http://localhost:${demoServerPort}`;
const maintenance = createDatabase(required('DATABASE_MAINTENANCE_URL'), { max: 1 });
const app = createDatabase(required('DATABASE_URL'), { max: 2 });
const redisUrl = process.env['REDIS_URL'];
const redis = redisUrl ? new Redis(redisUrl, { maxRetriesPerRequest: 2, lazyConnect: true }) : null;
const storage = new S3ObjectStorage(s3OptionsFromEnv());
const aiProvider = process.env['AI_PROVIDER']?.trim() || 'anthropic';

/**
 * Why the configured AI provider cannot run, before any call; undefined when it may. Anthropic
 * credentials can also come from an `ant auth login` profile, so a missing `ANTHROPIC_API_KEY` is
 * left to the first call, whose failure the seed reports the same way.
 */
function aiUnavailable(env: NodeJS.ProcessEnv): string | undefined {
  if (aiProvider === 'groq' && !env['GROQ_API_KEY']?.trim())
    return 'AI_PROVIDER is groq but GROQ_API_KEY is not set';
  try {
    providerFromEnv(env);
    return undefined;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

const skipAi = aiUnavailable(process.env);
/** The gateway the worker builds, writing usage rows; absent when the provider cannot run. */
const ai = skipAi
  ? undefined
  : { gateway: createAiGatewayFromEnv(new PgAiUsageStore(app.db)), documents: storage };

/** The worker's parse step, followed by the same result-cache invalidation the worker performs. */
const parseRun: ParseRunner = async (job) => {
  const result = await processParseJob(job, { db: app.db, parserFactory, ...(ai ? { ai } : {}) });
  if (redis) await bumpRecordVersions(redis, job.tenantId, result.writtenEntityTypeIds);
  return result;
};

async function standInIsUp(): Promise<boolean> {
  try {
    const res = await fetch(`${demoServerUrl}/healthz`, { signal: AbortSignal.timeout(2000) });
    return res.ok;
  } catch {
    return false;
  }
}

/** Serve the fixtures on DEMO_SERVER_PORT for this seed only, when nothing else does. */
async function ensureStandIn(): Promise<DemoServer | null> {
  if (await standInIsUp()) {
    log(`REST stand-in already listening on ${demoServerUrl}`);
    return null;
  }
  const fixtures = await loadDemoFixtures(resolve(root, 'fixtures/demo'));
  const server = await startDemoServer({
    port: demoServerPort,
    parties: fixtures.parties,
    movements: fixtures.movements,
    mutate: false,
  });
  log(`REST stand-in not running; serving fixtures on ${server.url} for the seed`);
  return server;
}

function documentsLine(d: DemoSeedResult['documents']): string {
  const head = `  source ${d.name} (pdf, AI parser, ${aiProvider} provider) → transaction:`;
  if (d.parse)
    return `${head} ${d.uploaded} statements stored, created ${d.parse.created}, merged ${d.parse.merged}, queued for review ${d.parse.queued}, rejected ${d.parse.rejected}; ${d.pendingReview} pending review`;
  if (d.notParsedBecause === 'already_parsed')
    return `${head} already parsed; ${d.pendingReview} pending review`;
  return `${head} NOT PARSED (${d.message ?? d.notParsedBecause ?? 'unknown'}); ${d.pendingReview} pending review`;
}

function printSummary(result: DemoSeedResult): void {
  const webPort = process.env['WEB_PORT'] ?? '3000';
  const baseDomain = process.env['TENANT_BASE_DOMAIN'] ?? 'localhost';
  const platformHost = process.env['PLATFORM_HOST'] ?? `admin.${baseDomain}`;
  const scheduleText = (s: DemoSeedResult['sources'][number]['schedule']): string =>
    s.kind === 'manual'
      ? 'manual'
      : s.kind === 'interval'
        ? `every ${s.everyMinutes} min`
        : `cron ${s.expression}`;
  const runText = (s: DemoSeedResult['sources'][number]): string => {
    if (!s.run)
      return s.notRunBecause === 'already_succeeded' ? 'already ran, not run again' : 'not run';
    const r = s.run;
    return `${r.status}: fetched ${r.fetched}, new raw ${r.newRawRecords}, created ${r.created}, merged ${r.merged}, rejected ${r.rejected}, health ${r.health}${r.error ? ` (${r.error})` : ''}`;
  };
  const lines = [
    '',
    `Demo tenant "${result.tenant.slug}" (${result.tenant.id})`,
    `  users: ${result.tenant.users.join(', ')} (password: SEED_TENANT_USER_PASSWORD)`,
    `  entity types: ${Object.keys(result.entityTypes).join(', ')}`,
    ...result.uploads.map(
      (u) =>
        `  upload ${u.file} → ${u.entityType}: raw ${u.rawRecords}, created ${u.created}, merged ${u.merged}, rejected ${u.rejected}${u.skipped ? ' (already parsed)' : ''}`,
    ),
    ...result.sources.map(
      (s) =>
        `  source ${s.name} (${s.connector}, ${scheduleText(s.schedule)}) → ${s.entityType}: ${runText(s)}${s.created ? '' : ' (already present)'}`,
    ),
    documentsLine(result.documents),
    `  typed records: ${Object.entries(result.records)
      .map(([k, n]) => `${k} ${n}`)
      .join(', ')}`,
    `  semantic definitions: ${result.definitions}; published pages: ${result.pages.join(', ')}; menu: main`,
    `  demo_source.movements: ${result.demoSource.rows} rows (${result.demoSource.added} added this run)`,
    '',
    `  portal:  http://${result.tenant.slug}.${baseDomain}:${webPort}/overview`,
    `  console: http://${platformHost}:${webPort} (platform admin: SEED_PLATFORM_ADMIN_EMAIL)`,
    `  REST stand-in: ${demoServerUrl}/api/movements?page=1`,
    '',
  ];
  console.log(lines.join('\n'));
}

let standIn: DemoServer | null = null;
try {
  const registry = await loadConnectorRegistry(process.env, log);
  const secretBox = SecretBox.fromEnv();
  standIn = await ensureStandIn();

  /** The worker's connector run; a failure is recorded on the run and the source, as the worker does. */
  const runConnector: ConnectorRunner = async (job) => {
    try {
      const result = await processConnectorRun(job, {
        db: app.db,
        registry,
        secretBox,
        parserFactory,
      });
      if (redis) await bumpRecordVersions(redis, job.tenantId, result.writtenEntityTypeIds);
      return result;
    } catch (e) {
      if (!(e instanceof ConnectorRunError)) throw e;
      await markConnectorRunFailed(app.db, job, e);
      return {
        runId: e.runId,
        status: 'failed',
        fetched: 0,
        newRawRecords: 0,
        created: 0,
        merged: 0,
        rejected: 0,
        health: 'failing',
        error: e.message,
      };
    }
  };

  const result = await seedDemo(maintenance.sql, app.db, {
    tenantUserPassword: required('SEED_TENANT_USER_PASSWORD'),
    fixturesDir: resolve(root, 'fixtures'),
    storage,
    parseRun,
    ...(skipAi ? { aiUnavailable: skipAi } : {}),
    validateWidget,
    connectors: registry,
    secretBox,
    sources: {
      demoServerUrl,
      databaseUrl: required('DATABASE_URL'),
      sheetUrl: sheetUrl && sheetUrl.length > 0 ? sheetUrl : undefined,
    },
    runConnector,
    log,
  });
  printSummary(result);
} finally {
  await standIn?.close();
  await app.close();
  await maintenance.close();
  redis?.disconnect();
}
