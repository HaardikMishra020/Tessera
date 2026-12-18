import { eq, sql } from 'drizzle-orm';
import { tenantSettingsSchema, type FxRates, type TenantSettings } from '@tessera/schemas';
import { tenants } from '../schema/tenancy';
import type { TenantTransaction } from '../tenant-scope';
import { ConfigObjectRepository } from './config-objects';

/** What the semantic compiler needs to keep money metrics in one currency (Spec 02, R2.22). */
export interface CurrencySettings {
  reportingCurrency?: string;
  rates?: Pick<FxRates, 'baseCurrency' | 'rates'>;
}

/**
 * The tenant's own settings (`tenants.settings`, validated by `tenantSettingsSchema`), read and
 * written inside the tenant's transaction. `tenants` is a platform table without row-level
 * security, so every statement here names the scope's own tenant id and no other.
 */
export class TenantSettingsRepository {
  constructor(
    private readonly tx: TenantTransaction,
    private readonly tenantId: string,
  ) {}

  /** The stored settings; a row that no longer parses reads as no settings rather than failing every query. */
  async get(): Promise<TenantSettings> {
    const [row] = await this.tx
      .select({ settings: tenants.settings })
      .from(tenants)
      .where(eq(tenants.id, this.tenantId))
      .limit(1);
    const parsed = tenantSettingsSchema.safeParse(row?.settings ?? {});
    return parsed.success ? parsed.data : {};
  }

  /** Merges `patch` into the stored settings (a key set to undefined is left as it is) and returns the result. */
  async update(patch: TenantSettings): Promise<TenantSettings> {
    const next = tenantSettingsSchema.parse({ ...(await this.get()), ...patch });
    const [row] = await this.tx
      .update(tenants)
      .set({ settings: next, updatedAt: sql`now()` })
      .where(eq(tenants.id, this.tenantId))
      .returning({ settings: tenants.settings });
    if (!row) throw new Error(`TenantSettingsRepository: tenant ${this.tenantId} not found`);
    return tenantSettingsSchema.parse(row.settings);
  }
}

/**
 * The tenant's reporting currency and published rate table (R2.22), as the semantic compiler takes
 * them. When more than one `fx_rates` object is published, the one whose base is the reporting
 * currency wins, then the first by key. Drafts never convert anything.
 */
export async function readCurrencySettings(
  tx: TenantTransaction,
  tenantId: string,
): Promise<CurrencySettings> {
  const { reportingCurrency } = await new TenantSettingsRepository(tx, tenantId).get();
  const tables = (await new ConfigObjectRepository(tx, tenantId).list('fx_rates')).flatMap((row) =>
    row.published?.kind === 'fx_rates' ? [row.published] : [],
  );
  const table = tables.find((t) => t.baseCurrency === reportingCurrency) ?? tables[0];
  const settings: CurrencySettings = {};
  if (reportingCurrency) settings.reportingCurrency = reportingCurrency;
  if (table) settings.rates = { baseCurrency: table.baseCurrency, rates: table.rates };
  return settings;
}
