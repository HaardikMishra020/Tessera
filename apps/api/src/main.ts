import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

/**
 * Modules named in TESSERA_MODULES are loaded during `NestFactory.create` by ModuleRegistryModule
 * and their connectors registered by ConnectorsModule.onModuleInit (ADR 0009); a misspelled module
 * name fails here, loudly.
 */
async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix('api/v1');
  const port = Number(process.env['API_PORT'] ?? 4000);
  await app.listen(port);
  console.log(`[@tessera/api] listening on http://localhost:${port}/api/v1`);
}

void bootstrap();
