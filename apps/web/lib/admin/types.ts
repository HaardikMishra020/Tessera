import type { ParserDefinition } from '@tessera/schemas';

/**
 * Shapes of the API responses the admin console reads. These mirror the view types exported by
 * apps/api; the configuration documents inside them are validated by @tessera/schemas on the API,
 * so the console treats them as `unknown` JSON to edit.
 */

export interface TenantView {
  id: string;
  slug: string;
  name: string;
  status: 'active' | 'suspended';
  createdAt: string;
}

export interface EntityTypeView {
  id: string;
  key: string;
  definition: {
    key: string;
    name: string;
    fields: { key: string; name: string; type: string; required?: boolean }[];
  };
  version: number;
  status: 'active' | 'archived';
  createdAt: string;
  updatedAt: string;
}

export interface ArchetypeView {
  key: string;
  name: string;
  description: string;
}

export interface UploadRunView {
  id: string;
  trigger: string;
  status: 'running' | 'succeeded' | 'failed';
  startedAt: string;
  finishedAt: string | null;
  fetched: number;
  written: number;
  merged: number;
  rejected: number;
  error: string | null;
  metadata: Record<string, unknown>;
}

/** A source's parser: a column mapping or an AI extraction parser (Spec 03, R3.13). */
export interface ParserView {
  id: string;
  kind: ParserDefinition['kind'];
  version: number;
  status: string;
  definition: ParserDefinition;
  updatedAt: string;
}

export interface PreviewRow {
  rawRecordId: string;
  externalId: string | null;
  source: Record<string, unknown>;
  data: Record<string, unknown>;
  errors: { field: string | null; message: string }[];
}

export interface MappingPreview {
  runId: string | null;
  rows: PreviewRow[];
  summary: { wouldCreate: number; wouldReject: number; previewed: number };
  missingColumns: string[];
}

export interface DefinitionView {
  kind: 'dimension' | 'metric';
  key: string;
  version: number;
  definition: unknown;
  updatedAt: string;
}

export interface SemanticModelView {
  entityTypes: {
    key: string;
    name: string;
    fields: { key: string; name: string; type: string; referenceTo?: string }[];
    timeField?: string;
  }[];
  relations: { fromEntity: string; field: string; toEntity: string }[];
  dimensions: { key: string; name: string; entityType: string; field: string }[];
  metrics: { key: string; name: string }[];
}

/** URL segment of each configuration object kind, as the config API names them. */
export type ConfigKindSegment = 'pages' | 'menus' | 'filter-sets' | 'fx-rates';

export interface ConfigObjectSummary {
  kind: string;
  key: string;
  name: string;
  draftVersion: number;
  publishedVersion: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface ConfigObjectView extends ConfigObjectSummary {
  state: 'draft' | 'published';
  version: number;
  document: unknown;
}

export interface ConfigVersionView {
  version: number;
  state: 'draft' | 'published' | 'rolled_back';
  document: unknown;
  sourceVersion: number | null;
  /** `generationId` names the assistant proposal an AI version came from (Spec 06, T6.5). */
  author: { type: string; id: string | null; generationId?: string | null };
  createdAt: string;
}

export interface RoleView {
  id: string;
  name: string;
  isSystem: boolean;
  permissions: string[];
}

export interface UserView {
  id: string;
  email: string;
  status: 'invited' | 'active' | 'disabled';
  roles: { id: string; name: string }[];
  createdAt: string;
  updatedAt: string;
}

export interface AuditEntryView {
  id: string;
  actorType: string;
  actorId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  before: unknown;
  after: unknown;
  correlationId: string | null;
  at: string;
}

export interface AuditPage {
  entries: AuditEntryView[];
  limit: number;
  offset: number;
}

/** One step of `GET /onboarding` (Spec 05, section 5.2). */
export interface OnboardingStepView {
  key: string;
  position: number;
  title: string;
  description: string;
  status: 'todo' | 'done' | 'not_needed';
  detail: string;
  evidence: Record<string, number>;
  href: string;
  surface: 'admin' | 'portal';
  optional: boolean;
  notNeeded: { actorType: string; actorId: string | null; at: string } | null;
}

export interface OnboardingView {
  tenant: { slug: string; name: string; status: 'active' | 'suspended' } | null;
  steps: OnboardingStepView[];
  completed: number;
  total: number;
}

/** One row of `GET /platform/onboarding`. */
export interface TenantOnboardingProgress {
  tenantId: string;
  slug: string;
  completed: number;
  total: number;
}

/** What a module contributes, by kind (`GET /modules`, Spec 06). */
export interface ModuleContributionKeys {
  widgetTypes: string[];
  archetypes: string[];
  pages: string[];
  menus: string[];
  connectors: string[];
  permissions: string[];
}

/** One loaded module with its state for the tenant (`GET /modules`). */
export interface ModuleView {
  key: string;
  name: string;
  version: string;
  description: string | null;
  platform: boolean;
  enabled: boolean;
  canDisable: boolean;
  contributes: ModuleContributionKeys;
}

/** An object the first enable seeded as a draft, or found already there (R6.3). */
export interface SeededObjectView {
  kind: 'page' | 'menu';
  key: string;
  outcome: 'seeded' | 'exists';
  objectId: string;
}

export interface ModuleEnableResult {
  module: ModuleView;
  seeded: SeededObjectView[];
}
