import { Inject, Injectable } from '@nestjs/common';
import type { PermissionRegistry, TenantContext } from '@tessera/core';
import {
  AuditLogRepository,
  tenantScope,
  type AuditLogRow,
  type DatabaseHandle,
} from '@tessera/db';
import { AuthService } from '../auth/auth.service';
import { DATABASE } from '../database/database.module';

export const MAX_AUDIT_PAGE = 200;

export interface AuditEntryView extends Omit<AuditLogRow, 'at'> {
  at: string;
}

export interface AuditPage {
  entries: AuditEntryView[];
  limit: number;
  offset: number;
}

/** The tenant's audit log, newest first, for holders of `audit.view` (R1.36). */
@Injectable()
export class AuditService {
  private readonly registry: PermissionRegistry;

  constructor(
    @Inject(DATABASE) private readonly database: DatabaseHandle,
    @Inject(AuthService) auth: AuthService,
  ) {
    this.registry = auth.registry;
  }

  async list(ctx: TenantContext, limit: number, offset: number): Promise<AuditPage> {
    this.registry.require(ctx, 'audit.view');
    const rows = await tenantScope(this.database.db, ctx, (tx) =>
      new AuditLogRepository(tx).list(limit, offset),
    );
    return {
      entries: rows.map((r) => ({ ...r, at: r.at.toISOString() })),
      limit,
      offset,
    };
  }
}
