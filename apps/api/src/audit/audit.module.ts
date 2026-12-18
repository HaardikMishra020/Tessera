import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AuditController } from './audit.controller';
import { AuditService } from './audit.service';

/** Read access to the tenant audit log (T1.15, R1.36). Writes happen through PgAuditWriter everywhere. */
@Module({
  imports: [AuthModule],
  providers: [AuditService],
  controllers: [AuditController],
})
export class AuditModule {}
