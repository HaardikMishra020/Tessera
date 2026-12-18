import { Global, Module } from '@nestjs/common';
import { S3ObjectStorage, s3OptionsFromEnv, type ObjectStorage } from '@tessera/connector-sdk';

export const OBJECT_STORAGE = Symbol('OBJECT_STORAGE');

@Global()
@Module({
  providers: [
    {
      provide: OBJECT_STORAGE,
      useFactory: (): ObjectStorage => new S3ObjectStorage(s3OptionsFromEnv()),
    },
  ],
  exports: [OBJECT_STORAGE],
})
export class StorageModule {}
