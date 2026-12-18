import { z } from 'zod';
import { displayNameSchema, isoCurrencySchema, keySchema } from './common';
import { onboardingSettingsSchema } from './onboarding';

/** A calendar date, `YYYY-MM-DD`, that exists. */
const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date, YYYY-MM-DD')
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  }, 'not a calendar date');

/** A positive decimal written as a string, so a rate never passes through a float. */
const positiveDecimalSchema = z
  .string()
  .regex(/^\d{1,12}(\.\d{1,12})?$/, 'must be a decimal string such as "0.8571"')
  .refine((v) => Number(v) > 0, 'must be greater than zero');

/**
 * One rate: one unit of `currency` is worth `rate` units of the table's base currency from
 * `validFrom` (inclusive) until the next rate of the same currency.
 */
export const fxRateSchema = z.object({
  currency: isoCurrencySchema,
  validFrom: isoDateSchema,
  rate: positiveDecimalSchema,
});
export type FxRate = z.infer<typeof fxRateSchema>;

/**
 * A rate table (Spec 02, R2.22): a configuration object of kind `fx_rates` with draft and published
 * versions like any other. The semantic compiler converts a money amount at the latest rate of its
 * currency on or before the record's date; the base currency converts at 1 and needs no rate.
 */
export const fxRatesSchema = z
  .object({
    kind: z.literal('fx_rates'),
    key: keySchema,
    name: displayNameSchema,
    baseCurrency: isoCurrencySchema,
    rates: z.array(fxRateSchema).min(1).max(20000),
  })
  .superRefine((t, ctx) => {
    const seen = new Set<string>();
    for (const [i, r] of t.rates.entries()) {
      if (r.currency === t.baseCurrency) {
        ctx.addIssue({
          code: 'custom',
          path: ['rates', i, 'currency'],
          message: 'the base currency converts at 1 and takes no rate',
        });
      }
      const id = `${r.currency}@${r.validFrom}`;
      if (seen.has(id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['rates', i, 'validFrom'],
          message: `a second ${r.currency} rate valid from ${r.validFrom}`,
        });
      }
      seen.add(id);
    }
  });
export type FxRates = z.infer<typeof fxRatesSchema>;

/**
 * The tenant's own settings, stored in `tenants.settings`. Unknown keys are kept so later
 * increments can add settings without a migration.
 */
export const tenantSettingsSchema = z.looseObject({
  /**
   * Currency every money metric is reported in (R2.22). With a published `fx_rates` table money is
   * converted into it; without one, money results are split by currency.
   */
  reportingCurrency: isoCurrencySchema.optional(),
  /** Onboarding steps an administrator marked "not needed" (Spec 05, R5.2). */
  onboarding: onboardingSettingsSchema.optional(),
});
export type TenantSettings = z.infer<typeof tenantSettingsSchema>;
