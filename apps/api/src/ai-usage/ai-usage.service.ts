import { Inject, Injectable } from '@nestjs/common';
import { defaultMonthlyTokensFromEnv } from '@tessera/ai';
import {
  ValidationError,
  type AiGateway,
  type PermissionRegistry,
  type TenantContext,
} from '@tessera/core';
import {
  AiUsageRepository,
  monthStartUtc,
  tenantScope,
  type AiUsageRow,
  type DatabaseHandle,
} from '@tessera/db';
import { AI_GATEWAY } from '../ai/ai.module';
import { AuthService } from '../auth/auth.service';
import { DATABASE } from '../database/database.module';
import { TenantsService } from '../tenants/tenants.service';
import {
  summariseUsage,
  totalsOf,
  usageMonth,
  type UsageGroup,
  type UsageMonth,
  type UsageSummary,
  type UsageTotals,
} from './ai-usage-summary';

/** Reading AI usage is an audit concern (Spec 03 section 5.3): the audit permission opens it. */
export const AI_USAGE_PERMISSION = 'audit.view';

/** The tenant's monthly allowance and where it comes from (R3.6). */
export interface UsageLimitView {
  tokens: number;
  source: 'tenant' | 'platform';
}

/** `GET /ai/usage?month=YYYY-MM`: one tenant's month (R3.25). */
export interface TenantAiUsageView extends UsageSummary {
  month: string;
  from: string;
  to: string;
  /** True when the month is the current UTC month, so the totals are month to date. */
  current: boolean;
  limit: UsageLimitView;
  /** The provider and model this API's gateway is configured with now. */
  gateway: { provider: string; model: string };
}

/** One tenant's line of `GET /platform/ai-usage`. */
export interface TenantUsageLine extends UsageTotals {
  tenantId: string;
  slug: string;
  name: string;
  limit: UsageLimitView;
  byPurpose: UsageGroup[];
}

/** `GET /platform/ai-usage?month=YYYY-MM`: every tenant's month, for platform administrators. */
export interface PlatformAiUsageView {
  month: string;
  from: string;
  to: string;
  current: boolean;
  totals: UsageTotals;
  tenants: TenantUsageLine[];
}

/**
 * AI usage for the admin console (Spec 03, R3.25): the `ai_usage` rows of a calendar month (UTC),
 * totalled by purpose, outcome and model, with the newest calls and the tenant's monthly limit.
 * Each tenant is read inside its own `tenantScope`; the platform view walks the tenants one scope
 * at a time, as the platform onboarding list does, so no row-level security is bypassed.
 */
@Injectable()
export class AiUsageService {
  private readonly permissions: PermissionRegistry;
  private readonly platformDefault: number;

  constructor(
    @Inject(DATABASE) private readonly database: DatabaseHandle,
    @Inject(AI_GATEWAY) private readonly gateway: AiGateway,
    @Inject(TenantsService) private readonly tenants: TenantsService,
    @Inject(AuthService) auth: AuthService,
  ) {
    this.permissions = auth.registry;
    this.platformDefault = defaultMonthlyTokensFromEnv();
  }

  async tenantUsage(ctx: TenantContext, month: string | undefined): Promise<TenantAiUsageView> {
    this.permissions.require(ctx, AI_USAGE_PERMISSION);
    const range = this.monthOf(month);
    const { rows, limit } = await this.read(ctx, range);
    return {
      month: range.month,
      from: range.from.toISOString(),
      to: range.to.toISOString(),
      current: isCurrent(range),
      limit,
      gateway: { provider: this.gateway.provider, model: this.gateway.model },
      ...summariseUsage(rows),
    };
  }

  /** Platform administrators only (the controller is `@PlatformOnly`). */
  async platformUsage(month: string | undefined): Promise<PlatformAiUsageView> {
    const range = this.monthOf(month);
    const lines: TenantUsageLine[] = [];
    const all: AiUsageRow[] = [];
    for (const t of await this.tenants.list()) {
      const { rows, limit } = await this.read({ tenantId: t.id }, range);
      all.push(...rows);
      const summary = summariseUsage(rows, 0);
      lines.push({
        tenantId: t.id,
        slug: t.slug,
        name: t.name,
        limit,
        ...summary.totals,
        byPurpose: summary.byPurpose,
      });
    }
    return {
      month: range.month,
      from: range.from.toISOString(),
      to: range.to.toISOString(),
      current: isCurrent(range),
      totals: totalsOf(all),
      tenants: lines,
    };
  }

  private monthOf(month: string | undefined): UsageMonth {
    const range = usageMonth(month);
    if (!range)
      throw new ValidationError('Invalid month', [
        { path: 'month', message: 'must be a month written YYYY-MM' },
      ]);
    return range;
  }

  private read(ctx: Pick<TenantContext, 'tenantId'>, range: UsageMonth) {
    return tenantScope(this.database.db, ctx, async (tx) => {
      const repo = new AiUsageRepository(tx, ctx.tenantId);
      const rows = await repo.list(range);
      const tenantLimit = await repo.monthlyTokenLimit();
      const limit: UsageLimitView =
        tenantLimit === null
          ? { tokens: this.platformDefault, source: 'platform' }
          : { tokens: tenantLimit, source: 'tenant' };
      return { rows, limit };
    });
  }
}

function isCurrent(range: UsageMonth): boolean {
  return range.from.getTime() === monthStartUtc(new Date()).getTime();
}
