import { z } from 'zod';

/**
 * The eight onboarding steps of the product vision, in order (Spec 05, R5.1, R5.2). Their status is
 * computed from the tenant's state; only the "not needed" marks below are stored.
 */
export const ONBOARDING_STEP_KEYS = [
  'tenant',
  'sources',
  'mappings',
  'ingestion',
  'dashboards',
  'modules',
  'users',
  'access',
] as const;
export const onboardingStepKeySchema = z.enum(ONBOARDING_STEP_KEYS);
export type OnboardingStepKey = z.infer<typeof onboardingStepKeySchema>;

/** The steps an administrator may mark "not needed" (R5.2: step 6 only). */
export const ONBOARDING_OPTIONAL_STEPS = [
  'modules',
] as const satisfies readonly OnboardingStepKey[];

/** Who marked a step "not needed", and when. */
export const onboardingMarkSchema = z.object({
  actorType: z.enum(['user', 'platform_admin', 'system', 'ai']),
  actorId: z.uuid().nullable(),
  at: z.iso.datetime({ offset: true }),
});
export type OnboardingMark = z.infer<typeof onboardingMarkSchema>;

/** `tenants.settings.onboarding`: the stored part of the checklist. */
export const onboardingSettingsSchema = z.object({
  notNeeded: z.partialRecord(onboardingStepKeySchema, onboardingMarkSchema).default({}),
});
export type OnboardingSettings = z.infer<typeof onboardingSettingsSchema>;
