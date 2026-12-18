import { Inject, Injectable } from '@nestjs/common';
import {
  ForbiddenError,
  NotFoundError,
  ValidationError,
  type PermissionRegistry,
  type TenantContext,
  type TenantModuleRegistry,
} from '@tessera/core';
import {
  OnboardingRepository,
  PgAuditWriter,
  TenantModuleRepository,
  TenantSettingsRepository,
  tenantScope,
  type DatabaseHandle,
  type TenantTransaction,
} from '@tessera/db';
import {
  onboardingStepKeySchema,
  type OnboardingSettings,
  type OnboardingStepKey,
} from '@tessera/schemas';
import { AuthService } from '../auth/auth.service';
import { DATABASE } from '../database/database.module';
import { TENANT_MODULE_REGISTRY } from '../tenant-modules/module-registry.module';
import { TenantsService } from '../tenants/tenants.service';
import {
  computeOnboardingSteps,
  isOptionalStep,
  onboardingProgress,
  type OnboardingStep,
} from './onboarding-steps';

/** `GET /onboarding`: the tenant, its eight steps and how many are complete (R5.1 to R5.3). */
export interface OnboardingView {
  tenant: { slug: string; name: string; status: 'active' | 'suspended' } | null;
  steps: OnboardingStep[];
  /** Steps done or marked not needed. */
  completed: number;
  total: number;
}

/** `GET /platform/onboarding`: one row per tenant for the platform tenant list. */
export interface TenantOnboardingProgress {
  tenantId: string;
  slug: string;
  completed: number;
  total: number;
}

/** Reading the checklist (tenant administrators; platform administrators hold every permission). */
export const ONBOARDING_VIEW_PERMISSION = 'users.manage';
/** Marking step 6 "not needed" is a decision about modules, so it takes the modules permission. */
export const ONBOARDING_MARK_PERMISSION = 'modules.manage';

/**
 * The onboarding checklist (Spec 05, T5.3). Status is computed on every read from the tenant's own
 * rows inside `tenantScope`; the only stored part is the "not needed" mark for step 6, kept in
 * `tenants.settings.onboarding` next to the other tenant settings and written with an audit row in
 * the same transaction.
 */
@Injectable()
export class OnboardingService {
  private readonly permissions: PermissionRegistry;

  constructor(
    @Inject(DATABASE) private readonly database: DatabaseHandle,
    @Inject(AuthService) auth: AuthService,
    @Inject(TENANT_MODULE_REGISTRY) private readonly registry: TenantModuleRegistry,
    @Inject(TenantsService) private readonly tenants: TenantsService,
  ) {
    this.permissions = auth.registry;
  }

  async view(ctx: TenantContext): Promise<OnboardingView> {
    this.permissions.require(ctx, ONBOARDING_VIEW_PERMISSION);
    return tenantScope(this.database.db, ctx, (tx) => this.read(tx, ctx.tenantId));
  }

  async markNotNeeded(ctx: TenantContext, key: string): Promise<OnboardingView> {
    return this.setMark(ctx, key, true);
  }

  async unmarkNotNeeded(ctx: TenantContext, key: string): Promise<OnboardingView> {
    return this.setMark(ctx, key, false);
  }

  /** Progress of every tenant, for platform administrators (each read in that tenant's own scope). */
  async progressOfAllTenants(): Promise<TenantOnboardingProgress[]> {
    const tenants = await this.tenants.list();
    const out: TenantOnboardingProgress[] = [];
    for (const t of tenants) {
      const view = await tenantScope(this.database.db, { tenantId: t.id }, (tx) =>
        this.read(tx, t.id),
      );
      out.push({ tenantId: t.id, slug: t.slug, completed: view.completed, total: view.total });
    }
    return out;
  }

  private async setMark(ctx: TenantContext, key: string, mark: boolean): Promise<OnboardingView> {
    if (ctx.actorType === 'ai')
      throw new ForbiddenError('Onboarding steps are never marked by AI', {
        permission: ONBOARDING_MARK_PERMISSION,
        tenantId: ctx.tenantId,
      });
    this.permissions.require(ctx, ONBOARDING_MARK_PERMISSION);
    const step = this.optionalStep(key);
    return tenantScope(this.database.db, ctx, async (tx) => {
      const settingsRepo = new TenantSettingsRepository(tx, ctx.tenantId);
      const settings = await settingsRepo.get();
      const current: OnboardingSettings = settings.onboarding ?? { notNeeded: {} };
      const before = current.notNeeded[step] ?? null;
      if (mark === (before !== null)) return this.read(tx, ctx.tenantId);
      const notNeeded: OnboardingSettings['notNeeded'] = Object.fromEntries(
        Object.entries(current.notNeeded).filter(([k]) => k !== step),
      );
      if (mark)
        notNeeded[step] = {
          actorType: ctx.actorType,
          actorId: ctx.actorId,
          at: new Date().toISOString(),
        };
      // `update` merges at the top level, so reportingCurrency, ai and other keys are kept.
      await settingsRepo.update({ onboarding: { ...current, notNeeded } });
      await new PgAuditWriter(tx).write(ctx, {
        action: mark ? 'onboarding.mark_not_needed' : 'onboarding.unmark_not_needed',
        targetType: 'onboarding_step',
        targetId: step,
        before: { notNeeded: before },
        after: { notNeeded: notNeeded[step] ?? null },
      });
      return this.read(tx, ctx.tenantId);
    });
  }

  private optionalStep(key: string): OnboardingStepKey {
    const parsed = onboardingStepKeySchema.safeParse(key);
    if (!parsed.success) throw new NotFoundError('Onboarding step', key);
    if (!isOptionalStep(parsed.data))
      throw new ValidationError(`Onboarding step ${key} cannot be marked not needed`, [
        { path: 'key', message: 'only the modules step may be marked not needed' },
      ]);
    return parsed.data;
  }

  private async read(tx: TenantTransaction, tenantId: string): Promise<OnboardingView> {
    const state = await new OnboardingRepository(tx, tenantId).state();
    const moduleRows = await new TenantModuleRepository(tx, tenantId).list();
    const enabledModules = [...this.registry.enabledKeys(moduleRows)].filter(
      (k) => !this.registry.isPlatform(k),
    ).length;
    const settings = await new TenantSettingsRepository(tx, tenantId).get();
    const steps = computeOnboardingSteps({
      state,
      enabledModules,
      settings: settings.onboarding,
    });
    const tenant = state.tenant
      ? { slug: state.tenant.slug, name: state.tenant.name, status: state.tenant.status }
      : null;
    return { tenant, steps, ...onboardingProgress(steps) };
  }
}
