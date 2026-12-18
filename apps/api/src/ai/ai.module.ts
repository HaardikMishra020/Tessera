import { Global, Module } from '@nestjs/common';
import { createAiGatewayFromEnv } from '@tessera/ai';
import type { AiGateway } from '@tessera/core';
import { PgAiUsageStore, type DatabaseHandle } from '@tessera/db';
import { DATABASE } from '../database/database.module';

/** Injection token for the `AiGateway` (Spec 03, T3.1). Inject with `@Inject(AI_GATEWAY)`. */
export const AI_GATEWAY = Symbol('AI_GATEWAY');

/**
 * The AI gateway for every API feature module (ADR 0010). The provider comes from `AI_PROVIDER`
 * (`anthropic`, `groq` or `fake`); an unknown provider or a Groq model without strict JSON Schema
 * output fails startup. No credential is read until the first call. Usage rows go to `ai_usage`
 * through the application role, each in its own tenant scope. Tests override this provider.
 */
@Global()
@Module({
  providers: [
    {
      provide: AI_GATEWAY,
      inject: [DATABASE],
      useFactory: (database: DatabaseHandle): AiGateway =>
        createAiGatewayFromEnv(new PgAiUsageStore(database.db)),
    },
  ],
  exports: [AI_GATEWAY],
})
export class AiModule {}
