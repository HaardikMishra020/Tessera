import { Global, Module } from '@nestjs/common';
import { createDatabase, type DatabaseHandle } from '@tessera/db';

export const DATABASE = Symbol('DATABASE');

/**
 * One connection pool for the process, under the application role (subject to row-level security).
 * Tests override this provider with a Testcontainers handle.
 */
@Global()
@Module({
  providers: [
    {
      provide: DATABASE,
      useFactory: (): DatabaseHandle => {
        const url = process.env['DATABASE_URL'];
        if (!url) throw new Error('DATABASE_URL is required');
        return createDatabase(url, { max: Number(process.env['DATABASE_POOL_SIZE'] ?? 10) });
      },
    },
  ],
  exports: [DATABASE],
})
export class DatabaseModule {}
