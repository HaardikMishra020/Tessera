import type { OnboardingState } from '@tessera/db';
import type { OnboardingSettings } from '@tessera/schemas';
import { describe, expect, it } from 'vitest';
import {
  computeOnboardingSteps,
  onboardingProgress,
  type OnboardingStepStatus,
} from '../src/onboarding/onboarding-steps';

/** Step status from seeded states, table-driven (Spec 05, T5.3, R5.2). */
const fresh: OnboardingState = {
  tenant: { slug: 'acme', name: 'Acme', status: 'active', routed: true },
  entityTypes: 0,
  sources: 0,
  uploadSources: 0,
  uploadSourcesWithRecords: 0,
  sourcesWithRuns: 0,
  sourcesWithRunsAndParser: 0,
  succeededRunsWithRecords: 0,
  records: 0,
  publishedPages: 0,
  publishedMenus: 0,
  users: 1,
  usersWithRoleBesidesFirst: 0,
};

const full: OnboardingState = {
  ...fresh,
  entityTypes: 2,
  sources: 1,
  uploadSources: 1,
  uploadSourcesWithRecords: 1,
  sourcesWithRuns: 2,
  sourcesWithRunsAndParser: 2,
  succeededRunsWithRecords: 3,
  records: 40,
  publishedPages: 2,
  publishedMenus: 1,
  users: 3,
  usersWithRoleBesidesFirst: 2,
};

const marked: OnboardingSettings = {
  notNeeded: { modules: { actorType: 'user', actorId: null, at: '2026-12-18T10:00:00.000Z' } },
};

type Row = [
  OnboardingStepStatus,
  OnboardingStepStatus,
  OnboardingStepStatus,
  OnboardingStepStatus,
  OnboardingStepStatus,
  OnboardingStepStatus,
  OnboardingStepStatus,
  OnboardingStepStatus,
];

const cases: {
  name: string;
  state: OnboardingState;
  enabledModules?: number;
  settings?: OnboardingSettings;
  expected: Row;
  completed: number;
}[] = [
  {
    name: 'fresh tenant',
    state: fresh,
    expected: ['done', 'todo', 'todo', 'todo', 'todo', 'todo', 'todo', 'todo'],
    completed: 1,
  },
  {
    name: 'upload source without records does not count',
    state: { ...fresh, uploadSources: 1 },
    expected: ['done', 'todo', 'todo', 'todo', 'todo', 'todo', 'todo', 'todo'],
    completed: 1,
  },
  {
    name: 'upload with records counts as a source',
    state: { ...fresh, uploadSources: 1, uploadSourcesWithRecords: 1 },
    expected: ['done', 'done', 'todo', 'todo', 'todo', 'todo', 'todo', 'todo'],
    completed: 2,
  },
  {
    name: 'partly set up: a source with runs, one of two mapped, failed runs only',
    state: { ...fresh, sources: 2, sourcesWithRuns: 2, sourcesWithRunsAndParser: 1 },
    expected: ['done', 'done', 'todo', 'todo', 'todo', 'todo', 'todo', 'todo'],
    completed: 2,
  },
  {
    name: 'partly set up: mapped and ingested, page published, no menu',
    state: {
      ...fresh,
      sources: 1,
      sourcesWithRuns: 1,
      sourcesWithRunsAndParser: 1,
      succeededRunsWithRecords: 1,
      records: 10,
      publishedPages: 1,
    },
    expected: ['done', 'done', 'done', 'done', 'done', 'todo', 'todo', 'todo'],
    completed: 5,
  },
  {
    name: 'step 6 marked not needed',
    state: fresh,
    settings: marked,
    expected: ['done', 'todo', 'todo', 'todo', 'todo', 'not_needed', 'todo', 'todo'],
    completed: 2,
  },
  {
    name: 'an enabled module wins over the mark',
    state: fresh,
    enabledModules: 1,
    settings: marked,
    expected: ['done', 'todo', 'todo', 'todo', 'todo', 'done', 'todo', 'todo'],
    completed: 2,
  },
  {
    name: 'fully set up',
    state: full,
    enabledModules: 1,
    expected: ['done', 'done', 'done', 'done', 'done', 'done', 'done', 'done'],
    completed: 8,
  },
  {
    name: 'fully set up but suspended: access is open',
    state: { ...full, tenant: { slug: 'acme', name: 'Acme', status: 'suspended', routed: true } },
    enabledModules: 1,
    expected: ['done', 'done', 'done', 'done', 'done', 'done', 'done', 'todo'],
    completed: 7,
  },
  {
    name: 'only the first administrator: users step open',
    state: { ...full, usersWithRoleBesidesFirst: 0 },
    settings: marked,
    expected: ['done', 'done', 'done', 'done', 'done', 'not_needed', 'todo', 'done'],
    completed: 7,
  },
];

describe('computeOnboardingSteps', () => {
  it.each(cases)('$name', ({ state, enabledModules = 0, settings, expected, completed }) => {
    const steps = computeOnboardingSteps({ state, enabledModules, settings });
    expect(steps.map((s) => s.status)).toEqual(expected);
    expect(onboardingProgress(steps)).toEqual({ completed, total: 8 });
  });

  it('lists the eight steps in order with links, one sentence and evidence', () => {
    const steps = computeOnboardingSteps({ state: full, enabledModules: 0, settings: marked });
    expect(steps.map((s) => [s.position, s.key, s.href, s.surface])).toEqual([
      [1, 'tenant', '/admin/entity-types', 'admin'],
      [2, 'sources', '/admin/sources', 'admin'],
      [3, 'mappings', '/admin/sources', 'admin'],
      [4, 'ingestion', '/admin/records', 'admin'],
      [5, 'dashboards', '/admin/pages', 'admin'],
      [6, 'modules', '/admin/modules', 'admin'],
      [7, 'users', '/admin/users', 'admin'],
      [8, 'access', '/', 'portal'],
    ]);
    for (const s of steps) expect(s.description).toMatch(/^[A-Z][^.]*\.$/);
    expect(steps.filter((s) => s.optional).map((s) => s.key)).toEqual(['modules']);
    expect(steps[1]?.detail).toBe('1 source, 1 upload source with records');
    expect(steps[3]?.evidence).toEqual({ succeededRunsWithRecords: 3, records: 40 });
    expect(steps[5]?.notNeeded).toEqual(marked.notNeeded.modules);
  });
});
