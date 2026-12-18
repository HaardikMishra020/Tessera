import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { seed, startTestDatabase, type TestDatabase } from '@tessera/db/testing';
import request from 'supertest';
import { randomBytes } from 'node:crypto';
import { ConnectorRegistry, MemoryObjectStorage, type ObjectStorage } from '@tessera/connector-sdk';
import { SecretBox, type AiGateway, type LoadedModule } from '@tessera/core';
import { PgAiUsageStore } from '@tessera/db';
import { fakeGateway, type AiFixture, type FakeGateway } from '@tessera/ai/testing';
import { AI_GATEWAY } from '../src/ai/ai.module';
import { AppModule } from '../src/app.module';
import { DATABASE } from '../src/database/database.module';
import { LOADED_MODULES } from '../src/tenant-modules/module-registry.module';
import { JOB_QUEUE, MemoryJobQueue, type JobQueue } from '../src/queue/job-queue';
import { MemoryQueryCache, QUERY_CACHE, type QueryCache } from '../src/semantic/query-cache';
import { CONNECTOR_REGISTRY, SECRET_BOX } from '../src/sources/connectors.module';
import { OBJECT_STORAGE } from '../src/storage/storage.module';

export const PASSWORD = 'tenant-local-password';
export const HOST_A = 'tenant-a.localhost:3000';
export const HOST_B = 'tenant-b.localhost:3000';
export const ADMIN_HOST = 'admin.localhost:3000';

export interface Harness {
  tdb: TestDatabase;
  app: INestApplication;
  /** The fake AI gateway when `ai` was given; its provider lists every request it answered. */
  ai: FakeGateway | null;
  server: Parameters<typeof request>[0];
  /** Sign in and return the Cookie header value. */
  signIn(host: string, email: string, password?: string): Promise<string>;
  /** A supertest agent-like helper: request with host and cookie preset. */
  as(
    host: string,
    cookie: string,
  ): {
    get(p: string): request.Test;
    post(p: string): request.Test;
    put(p: string): request.Test;
    delete(p: string): request.Test;
  };
  stop(): Promise<void>;
}

/** Boots the whole API against a migrated, seeded Testcontainers Postgres. */
export interface HarnessOptions {
  storage?: ObjectStorage;
  queue?: JobQueue;
  cache?: QueryCache;
  /** Connectors the API knows; default none. Tests register fakes here. */
  connectors?: ConnectorRegistry;
  /** Secret box for data source configuration; default a throwaway key. */
  secretBox?: SecretBox;
  /** Modules the API loaded; default none. Tests pass fixture manifests here. */
  modules?: LoadedModule[];
  /** A ready-made AI gateway (for example `fakeGateway(...).gateway`); wins over `ai`. */
  aiGateway?: AiGateway;
  /**
   * A fake AI gateway with these fixtures, recording usage in the test database. Without it the
   * API uses the gateway `AI_PROVIDER` selects, which tests never call.
   */
  ai?: { fixtures: AiFixture[]; defaultMonthlyTokens?: number };
}

export async function startHarness(options: HarnessOptions = {}): Promise<Harness> {
  process.env['PLATFORM_HOST'] = 'admin.localhost';
  // No modules are loaded in tests: connectors come from `options.connectors`.
  process.env['TESSERA_MODULES'] = '';
  const tdb = await startTestDatabase();
  await seed(tdb.admin, tdb.app.db, {
    platformAdminEmail: 'admin@tessera.local',
    platformAdminPassword: 'admin-local-password',
    tenantUserPassword: PASSWORD,
  });
  const ai = options.ai
    ? fakeGateway(options.ai.fixtures, {
        store: new PgAiUsageStore(tdb.app.db),
        ...(options.ai.defaultMonthlyTokens !== undefined
          ? { defaultMonthlyTokens: options.ai.defaultMonthlyTokens }
          : {}),
      })
    : null;
  let builder = Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(DATABASE)
    .useValue(tdb.app)
    .overrideProvider(OBJECT_STORAGE)
    .useValue(options.storage ?? new MemoryObjectStorage())
    .overrideProvider(JOB_QUEUE)
    .useValue(options.queue ?? new MemoryJobQueue())
    .overrideProvider(QUERY_CACHE)
    .useValue(options.cache ?? new MemoryQueryCache())
    .overrideProvider(CONNECTOR_REGISTRY)
    .useValue(options.connectors ?? new ConnectorRegistry())
    .overrideProvider(LOADED_MODULES)
    .useValue(options.modules ?? [])
    .overrideProvider(SECRET_BOX)
    .useValue(options.secretBox ?? SecretBox.fromKey(randomBytes(32)));
  const gateway = options.aiGateway ?? ai?.gateway;
  if (gateway) builder = builder.overrideProvider(AI_GATEWAY).useValue(gateway);
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication();
  app.setGlobalPrefix('api/v1');
  await app.init();
  const server = app.getHttpServer();
  const signIn = async (host: string, email: string, password = PASSWORD): Promise<string> => {
    const res = await request(server)
      .post('/api/v1/auth/sign-in')
      .set('Host', host)
      .send({ email, password });
    if (res.status !== 201)
      throw new Error(`sign-in failed: ${res.status} ${JSON.stringify(res.body)}`);
    const raw = res.headers['set-cookie'];
    const first = Array.isArray(raw) ? raw[0] : raw;
    return (first ?? '').split(';')[0] ?? '';
  };
  const as = (host: string, cookie: string) => ({
    get: (p: string) => request(server).get(`/api/v1${p}`).set('Host', host).set('Cookie', cookie),
    post: (p: string) =>
      request(server).post(`/api/v1${p}`).set('Host', host).set('Cookie', cookie),
    put: (p: string) => request(server).put(`/api/v1${p}`).set('Host', host).set('Cookie', cookie),
    delete: (p: string) =>
      request(server).delete(`/api/v1${p}`).set('Host', host).set('Cookie', cookie),
  });
  return {
    tdb,
    app,
    ai,
    server,
    signIn,
    as,
    async stop() {
      await app.close();
      await tdb.stop();
    },
  };
}
