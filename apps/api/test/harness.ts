import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { seed, startTestDatabase, type TestDatabase } from '@tessera/db/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { DATABASE } from '../src/database/database.module';

export const PASSWORD = 'tenant-local-password';
export const HOST_A = 'tenant-a.localhost:3000';
export const HOST_B = 'tenant-b.localhost:3000';
export const ADMIN_HOST = 'admin.localhost:3000';

export interface Harness {
  tdb: TestDatabase;
  app: INestApplication;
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
export async function startHarness(): Promise<Harness> {
  process.env['PLATFORM_HOST'] = 'admin.localhost';
  const tdb = await startTestDatabase();
  await seed(tdb.admin, tdb.app.db, {
    platformAdminEmail: 'admin@tessera.local',
    platformAdminPassword: 'admin-local-password',
    tenantUserPassword: PASSWORD,
  });
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(DATABASE)
    .useValue(tdb.app)
    .compile();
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
    server,
    signIn,
    as,
    async stop() {
      await app.close();
      await tdb.stop();
    },
  };
}
