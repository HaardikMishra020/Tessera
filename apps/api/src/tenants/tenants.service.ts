import { Inject, Injectable } from '@nestjs/common';
import { asc } from 'drizzle-orm';
import { ConflictError, hashPassword, ValidationError } from '@tessera/core';
import {
  PgAuditWriter,
  provisionTenant,
  schema,
  TENANT_SLUG_PATTERN,
  type DatabaseHandle,
} from '@tessera/db';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service';
import { DATABASE } from '../database/database.module';
import { TenantResolver } from './tenant-resolver.service';

export const createTenantSchema = z.object({
  slug: z
    .string()
    .min(1)
    .max(63)
    .regex(TENANT_SLUG_PATTERN, 'lower-case letters, digits and hyphens; a host label'),
  name: z.string().trim().min(1).max(200),
  adminEmail: z.string().email().max(320),
  adminPassword: z.string().min(8).max(1024),
});
export type CreateTenantInput = z.infer<typeof createTenantSchema>;

export interface TenantView {
  id: string;
  slug: string;
  name: string;
  status: 'active' | 'suspended';
  createdAt: string;
}

export interface CreatedTenant extends TenantView {
  adminUser: { id: string; email: string };
}

/**
 * Platform-level tenant management (R1.36): list every tenant and create one with its routing row,
 * records partition, default roles and first Tenant Admin, through the same `provisionTenant` the
 * seed uses. Platform tables carry no row-level security; the audit row goes into the new tenant.
 */
@Injectable()
export class TenantsService {
  constructor(
    @Inject(DATABASE) private readonly database: DatabaseHandle,
    @Inject(TenantResolver) private readonly resolver: TenantResolver,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}

  async list(): Promise<TenantView[]> {
    const rows = await this.database.db
      .select({
        id: schema.tenants.id,
        slug: schema.tenants.slug,
        name: schema.tenants.name,
        status: schema.tenants.status,
        createdAt: schema.tenants.createdAt,
      })
      .from(schema.tenants)
      .orderBy(asc(schema.tenants.slug));
    return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
  }

  async create(admin: { id: string; email: string }, body: unknown): Promise<CreatedTenant> {
    const parsed = createTenantSchema.safeParse(body);
    if (!parsed.success) {
      throw new ValidationError(
        'Invalid tenant',
        parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      );
    }
    const input = parsed.data;
    const taken = (await this.list()).some((t) => t.slug === input.slug);
    if (taken) throw new ConflictError(`Tenant ${input.slug} already exists`);
    const passwordHash = await hashPassword(input.adminPassword);
    const email = input.adminEmail.trim().toLowerCase();
    const tenant = await provisionTenant(this.database.db, {
      slug: input.slug,
      name: input.name,
      users: [{ email, passwordHash, roleName: 'Tenant Admin' }],
      afterProvision: (tx, t) =>
        new PgAuditWriter(tx).write(this.auth.platformContext(admin.id, t.id), {
          action: 'tenants.create',
          targetType: 'tenant',
          targetId: t.id,
          after: { slug: t.slug, name: t.name, adminEmail: email, admin: admin.email },
        }),
    });
    this.resolver.invalidate(tenant.slug);
    const adminUser = tenant.users[0];
    if (!adminUser) throw new Error('provisionTenant returned no admin user');
    return {
      id: tenant.id,
      slug: tenant.slug,
      name: tenant.name,
      status: 'active',
      createdAt: new Date().toISOString(),
      adminUser,
    };
  }
}
