import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';

/**
 * Modules named in TESSERA_MODULES are loaded during `NestFactory.create` by ModuleRegistryModule
 * and their connectors registered by ConnectorsModule.onModuleInit (ADR 0009); a misspelled module
 * name fails here, loudly.
 */
async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  // A configuration import carries up to 500 documents (Spec 09, R9.17); the default is 100 kB.
  app.useBodyParser('json', { limit: '5mb' });
  app.setGlobalPrefix('api/v1');
  const port = Number(process.env['API_PORT'] ?? 4000);
  await app.listen(port);
  console.log(`[@tessera/api] listening on http://localhost:${port}/api/v1`);
}

void bootstrap();
