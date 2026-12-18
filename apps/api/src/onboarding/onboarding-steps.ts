import {
  ONBOARDING_OPTIONAL_STEPS,
  ONBOARDING_STEP_KEYS,
  type OnboardingMark,
  type OnboardingSettings,
  type OnboardingStepKey,
} from '@tessera/schemas';
import type { OnboardingState } from '@tessera/db';

export type OnboardingStepStatus = 'todo' | 'done' | 'not_needed';

/** One step of the checklist (Spec 05, section 5.2), with the counts behind its status (R5.3). */
export interface OnboardingStep {
  key: OnboardingStepKey;
  /** 1 to 8, the order of the product vision. */
  position: number;
  title: string;
  /** One sentence on what the step asks for. */
  description: string;
  status: OnboardingStepStatus;
  /** The counts behind the status in words, e.g. "3 sources, 2 with runs". */
  detail: string;
  evidence: Record<string, number>;
  /** The screen that completes the step: an admin console route, or a portal path when `surface` is `portal`. */
  href: string;
  surface: 'admin' | 'portal';
  /** True for the steps an administrator may mark "not needed" (step 6 only). */
  optional: boolean;
  /** Who marked the step "not needed" and when; null when it is not marked. */
  notNeeded: OnboardingMark | null;
}

/** What the checklist reads besides the repository counts. */
export interface OnboardingInputs {
  state: OnboardingState;
  /** Modules enabled for the tenant beyond the platform modules. */
  enabledModules: number;
  settings: OnboardingSettings | undefined;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

interface StepRule {
  title: string;
  description: string;
  href: string;
  surface?: 'portal';
  done(i: OnboardingInputs): boolean;
  detail(i: OnboardingInputs): string;
  evidence(i: OnboardingInputs): Record<string, number>;
}

/**
 * The eight steps and the state that makes each done (R5.2). A rule reads only the counts; nothing
 * here is stored except the "not needed" marks the caller passes in.
 */
const RULES: Record<OnboardingStepKey, StepRule> = {
  tenant: {
    title: 'Create the tenant',
    description: 'The tenant exists with its subdomain, default roles and first administrator.',
    href: '/admin/entity-types',
    done: ({ state }) => state.tenant !== null,
    detail: ({ state }) => `${plural(state.entityTypes, 'entity type')} defined`,
    evidence: ({ state }) => ({ entityTypes: state.entityTypes }),
  },
  sources: {
    title: 'Configure data sources',
    description: 'Add a data source, or upload a file that brings in records.',
    href: '/admin/sources',
    done: ({ state }) => state.sources > 0 || state.uploadSourcesWithRecords > 0,
    detail: ({ state }) =>
      `${plural(state.sources, 'source')}, ${plural(state.uploadSourcesWithRecords, 'upload source')} with records`,
    evidence: ({ state }) => ({
      sources: state.sources,
      uploadSources: state.uploadSources,
      uploadSourcesWithRecords: state.uploadSourcesWithRecords,
    }),
  },
  mappings: {
    title: 'Configure parsers and mappings',
    description: 'Every source that has run has an active parser mapping it to an entity type.',
    href: '/admin/sources',
    done: ({ state }) =>
      state.sourcesWithRuns > 0 && state.sourcesWithRunsAndParser === state.sourcesWithRuns,
    detail: ({ state }) =>
      `${state.sourcesWithRunsAndParser} of ${plural(state.sourcesWithRuns, 'source')} with runs mapped`,
    evidence: ({ state }) => ({
      sourcesWithRuns: state.sourcesWithRuns,
      sourcesWithRunsAndParser: state.sourcesWithRunsAndParser,
    }),
  },
  ingestion: {
    title: 'Start ingestion',
    description: 'At least one run has succeeded and written records.',
    href: '/admin/records',
    done: ({ state }) => state.succeededRunsWithRecords > 0,
    detail: ({ state }) =>
      `${plural(state.succeededRunsWithRecords, 'succeeded run')} with records, ${plural(state.records, 'record')}`,
    evidence: ({ state }) => ({
      succeededRunsWithRecords: state.succeededRunsWithRecords,
      records: state.records,
    }),
  },
  dashboards: {
    title: 'Configure dashboards',
    description: 'Build a page in the builder and publish it.',
    href: '/admin/pages',
    done: ({ state }) => state.publishedPages > 0,
    detail: ({ state }) => `${plural(state.publishedPages, 'published page')}`,
    evidence: ({ state }) => ({ publishedPages: state.publishedPages }),
  },
  modules: {
    title: 'Enable modules',
    description: 'Enable a tenant-specific module, or mark the step not needed.',
    href: '/admin/modules',
    done: ({ enabledModules }) => enabledModules > 0,
    detail: ({ enabledModules }) => `${plural(enabledModules, 'module')} enabled`,
    evidence: ({ enabledModules }) => ({ enabledModules }),
  },
  users: {
    title: 'Create users and permissions',
    description: 'Add a user besides the first administrator and give them a role.',
    href: '/admin/users',
    done: ({ state }) => state.usersWithRoleBesidesFirst > 0,
    detail: ({ state }) =>
      `${plural(state.users, 'user')}, ${state.usersWithRoleBesidesFirst} besides the first administrator with a role`,
    evidence: ({ state }) => ({
      users: state.users,
      usersWithRoleBesidesFirst: state.usersWithRoleBesidesFirst,
    }),
  },
  access: {
    title: 'Give access on the subdomain',
    description:
      'The tenant is active and its portal answers with a published menu for users to open.',
    href: '/',
    surface: 'portal',
    done: ({ state }) =>
      state.tenant?.status === 'active' && state.tenant.routed && state.publishedMenus > 0,
    detail: ({ state }) =>
      `${state.tenant?.status ?? 'unknown'}, ${plural(state.publishedMenus, 'published menu')}`,
    evidence: ({ state }) => ({ publishedMenus: state.publishedMenus }),
  },
};

const OPTIONAL: ReadonlySet<OnboardingStepKey> = new Set(ONBOARDING_OPTIONAL_STEPS);

export function isOptionalStep(key: OnboardingStepKey): boolean {
  return OPTIONAL.has(key);
}

/** The checklist from the tenant's state (R5.2). A done step stays done even when also marked. */
export function computeOnboardingSteps(inputs: OnboardingInputs): OnboardingStep[] {
  return ONBOARDING_STEP_KEYS.map((key, index) => {
    const rule = RULES[key];
    const optional = OPTIONAL.has(key);
    const mark = optional ? (inputs.settings?.notNeeded[key] ?? null) : null;
    const status: OnboardingStepStatus = rule.done(inputs) ? 'done' : mark ? 'not_needed' : 'todo';
    return {
      key,
      position: index + 1,
      title: rule.title,
      description: rule.description,
      status,
      detail: rule.detail(inputs),
      evidence: rule.evidence(inputs),
      href: rule.href,
      surface: rule.surface ?? 'admin',
      optional,
      notNeeded: mark,
    };
  });
}

/** Steps done or marked not needed, of the eight. */
export function onboardingProgress(steps: readonly OnboardingStep[]): {
  completed: number;
  total: number;
} {
  return { completed: steps.filter((s) => s.status !== 'todo').length, total: steps.length };
}
