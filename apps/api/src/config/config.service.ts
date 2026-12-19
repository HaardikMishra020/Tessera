import { Inject, Injectable } from '@nestjs/common';
import {
  ConflictError,
  createEvent,
  ForbiddenError,
  InvariantError,
  NotFoundError,
  ValidationError,
  type ModuleManifest,
  type PermissionRegistry,
  type TenantContext,
  type TenantContributions,
  type TenantModuleRegistry,
} from '@tessera/core';
import {
  ConfigObjectRepository,
  PgAuditWriter,
  PgOutboxAppender,
  tenantScope,
  type ConfigObjectKind,
  type ConfigObjectRow,
  type ConfigObjectVersionRow,
  type ConfigVersionState,
  type DatabaseHandle,
  type TenantTransaction,
} from '@tessera/db';
import {
  filterSetSchema,
  fxRatesSchema,
  menuSchema,
  pageSchema,
  type ConfigObject,
  type MenuItem,
} from '@tessera/schemas';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service';
import { DATABASE } from '../database/database.module';
import {
  TENANT_MODULE_REGISTRY,
  tenantContributions,
} from '../tenant-modules/module-registry.module';
import { visibleMenuItems } from './menu-visibility';
import { WIDGET_OPTIONS_VALIDATOR, type WidgetOptionsValidator } from './widget-options-validator';

export type ConfigState = 'draft' | 'published';

/** One line of the list endpoint. */
export interface ConfigObjectSummary {
  kind: ConfigObjectKind;
  key: string;
  name: string;
  draftVersion: number;
  publishedVersion: number | null;
  createdAt: string;
  updatedAt: string;
}

/** The document served to the portal or the preview. */
export interface ConfigObjectView extends ConfigObjectSummary {
  state: ConfigState;
  version: number;
  document: ConfigObject;
}

export interface ConfigVersionView {
  version: number;
  state: ConfigVersionState;
  document: ConfigObject;
  sourceVersion: number | null;
  /**
   * Who wrote the version. For an AI version (`type` 'ai'), `id` is the user who approved the
   * proposal and `generationId` the proposal it came from (Spec 06, R6.16); otherwise null.
   */
  author: {
    type: ConfigObjectVersionRow['actorType'];
    id: string | null;
    generationId: string | null;
  };
  createdAt: string;
}

export interface GetOptions {
  state: ConfigState;
  /** Menus only: remove the items the caller may not see (R1.35). */
  visible: boolean;
}

/** What seeding one module contribution did (R6.3). */
export interface SeededObject {
  kind: ConfigObjectKind;
  key: string;
  /** `seeded`: created as a draft; `exists`: the tenant already had an object with this key. */
  outcome: 'seeded' | 'exists';
  objectId: string;
}

export const rollbackBodySchema = z.object({ version: z.number().int().min(1) });

const SCHEMAS = {
  page: pageSchema,
  menu: menuSchema,
  filter_set: filterSetSchema,
  fx_rates: fxRatesSchema,
} as const;

type Issue = { path: string; message: string };

function summary(row: ConfigObjectRow): ConfigObjectSummary {
  return {
    kind: row.kind,
    key: row.key,
    name: row.name,
    draftVersion: row.draftVersion,
    publishedVersion: row.publishedVersion,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function versionView(row: ConfigObjectVersionRow): ConfigVersionView {
  return {
    version: row.version,
    state: row.state,
    document: row.document,
    sourceVersion: row.sourceVersion,
    author: { type: row.actorType, id: row.actorId, generationId: row.generationId },
    createdAt: row.createdAt.toISOString(),
  };
}

/** The display name copied out of the document for listings. */
function nameOf(document: ConfigObject): string {
  switch (document.kind) {
    case 'page':
      return document.title ?? document.key;
    case 'menu':
      return document.key;
    case 'filter_set':
    case 'fx_rates':
      return document.name;
  }
}

function collectMenuPermissions(items: MenuItem[], path: string, into: [string, string][]): void {
  for (const [i, item] of items.entries()) {
    if (item.permission) into.push([`${path}.${i}.permission`, item.permission]);
    if (item.children) collectMenuPermissions(item.children, `${path}.${i}.children`, into);
  }
}

/**
 * A page may use a module's widget type only while the tenant has that module enabled (Spec 06,
 * R6.2, R6.4): saving or publishing one with a disabled module's type is refused. Seeding runs
 * inside the enable, so the module's own pages always pass.
 */
function refuseHiddenWidgetTypes(document: ConfigObject, contributions: TenantContributions): void {
  if (document.kind !== 'page') return;
  const issues = document.widgets.flatMap((widget, i): Issue[] =>
    contributions.allowsWidgetType(widget.type)
      ? []
      : [
          {
            path: `widgets.${i}.type`,
            message: `widget type "${widget.type}" belongs to a module that is not enabled for this tenant`,
          },
        ],
  );
  if (issues.length > 0) throw new ValidationError('Widget type not available', issues);
}

/**
 * Pages, menus, filter sets and rate tables (R1.30, R1.32, R1.35; R2.22). Every object has a draft that editors
 * change and preview, and a published version that the portal renders. Publishing copies the
 * draft; rolling back makes an older version the published one and the new draft. Each step
 * writes a history row with its author, an audit row and an outbox event inside one transaction.
 */
@Injectable()
export class ConfigService {
  private readonly registry: PermissionRegistry;

  constructor(
    @Inject(DATABASE) private readonly database: DatabaseHandle,
    @Inject(AuthService) auth: AuthService,
    @Inject(WIDGET_OPTIONS_VALIDATOR)
    private readonly validateWidgetOptions: WidgetOptionsValidator,
    @Inject(TENANT_MODULE_REGISTRY) private readonly modules: TenantModuleRegistry,
  ) {
    this.registry = auth.registry;
  }

  /**
   * Published objects the caller may open; drafts too when the caller may preview or edit. Objects
   * seeded by a module the tenant has disabled are left out for everyone (R6.4); they are kept and
   * come back unchanged when the module is enabled again.
   */
  async list(ctx: TenantContext, kind: ConfigObjectKind): Promise<ConfigObjectSummary[]> {
    this.registry.require(ctx, 'pages.view');
    const { rows, contributions } = await tenantScope(this.database.db, ctx, async (tx) => ({
      rows: await new ConfigObjectRepository(tx, ctx.tenantId).list(kind),
      contributions: await tenantContributions(tx, ctx.tenantId, this.modules),
    }));
    const everything = this.canPreview(ctx);
    return rows
      .filter((row) => contributions.servesObjectOf(row.moduleKey))
      .filter(
        (row) =>
          everything ||
          (row.published !== null &&
            (row.published.kind !== 'page' || this.holds(ctx, row.published.permission))),
      )
      .map(summary);
  }

  async get(
    ctx: TenantContext,
    kind: ConfigObjectKind,
    key: string,
    options: GetOptions,
  ): Promise<ConfigObjectView> {
    this.registry.require(ctx, options.state === 'draft' ? 'pages.preview' : 'pages.view');
    return tenantScope(this.database.db, ctx, async (tx) => {
      const repo = new ConfigObjectRepository(tx, ctx.tenantId);
      const row = await repo.byKey(kind, key);
      const document = row && (options.state === 'draft' ? row.draft : row.published);
      if (!row || !document) throw new NotFoundError(this.label(kind, options.state), key);
      const contributions = await tenantContributions(tx, ctx.tenantId, this.modules);
      // A disabled module's published objects leave the portal; drafts stay previewable (R6.4).
      if (options.state === 'published' && !contributions.servesObjectOf(row.moduleKey))
        throw new NotFoundError(this.label(kind, options.state), key);
      if (document.kind === 'page') this.requirePagePermission(ctx, document.permission);
      const served =
        options.visible && document.kind === 'menu'
          ? await this.visibleMenu(ctx, repo, document, contributions, row.moduleKey === null)
          : document;
      return {
        ...summary(row),
        state: options.state,
        version: options.state === 'draft' ? row.draftVersion : (row.publishedVersion ?? 0),
        document: served,
      };
    });
  }

  /** Saves the draft, creating the object on first save. `expectedVersion` is the draft version edited. */
  async save(
    ctx: TenantContext,
    kind: ConfigObjectKind,
    key: string,
    body: unknown,
    expectedVersion: number | null,
  ): Promise<ConfigObjectView> {
    this.registry.require(ctx, 'pages.edit');
    const document = this.validate(kind, key, body);
    return tenantScope(this.database.db, ctx, (tx) =>
      this.writeDraft(tx, ctx, kind, key, document, expectedVersion, null),
    );
  }

  /**
   * `save` inside the caller's transaction, with the same checks, history row, audit row and
   * event, for writes that create several objects in one transaction. It writes the draft only;
   * publishing stays a human step.
   *
   * - The approval of an AI proposal (Spec 06, R6.16) passes the AI actor acting for the approver,
   *   and `generationId` names the proposal on the version row.
   * - A configuration import (Spec 09, R9.21) passes the person's own context and no generation.
   *
   * An AI actor always names its proposal, and a proposal is only ever written by an AI actor.
   */
  async saveDraftIn(
    tx: TenantTransaction,
    ctx: TenantContext,
    kind: ConfigObjectKind,
    key: string,
    body: unknown,
    expectedVersion: number | null,
    generationId: string | null,
  ): Promise<ConfigObjectView> {
    this.registry.require(ctx, 'pages.edit');
    if (generationId !== null && (ctx.actorType !== 'ai' || ctx.actorId === null))
      throw new InvariantError('A proposal draft is written by an AI actor with its approver');
    if (generationId === null && ctx.actorType === 'ai')
      throw new InvariantError('An AI draft names the proposal it came from');
    const document = this.validate(kind, key, body);
    return this.writeDraft(tx, ctx, kind, key, document, expectedVersion, generationId);
  }

  private async writeDraft(
    tx: TenantTransaction,
    ctx: TenantContext,
    kind: ConfigObjectKind,
    key: string,
    document: ConfigObject,
    expectedVersion: number | null,
    generationId: string | null,
  ): Promise<ConfigObjectView> {
    refuseHiddenWidgetTypes(document, await tenantContributions(tx, ctx.tenantId, this.modules));
    const repo = new ConfigObjectRepository(tx, ctx.tenantId);
    const current = await repo.byKey(kind, key);
    const currentVersion = current?.draftVersion ?? 0;
    if (expectedVersion !== null && expectedVersion !== currentVersion)
      throw new ConflictError(`${this.label(kind)} ${key} was changed by someone else`, {
        currentVersion,
      });
    const name = nameOf(document);
    const row = current
      ? await repo.updateDraft(current.id, current.draftVersion, { name, draft: document })
      : await repo.insert({ kind, key, name, draft: document });
    if (!row)
      throw new ConflictError(`${this.label(kind)} ${key} was changed by someone else`, {
        currentVersion,
      });
    await repo.appendVersion({
      objectId: row.id,
      version: row.draftVersion,
      state: 'draft',
      document,
      actorType: ctx.actorType,
      actorId: ctx.actorId,
      generationId,
    });
    await new PgAuditWriter(tx).write(ctx, {
      action: 'config.save',
      targetType: 'config_object',
      targetId: row.id,
      before: current?.draft ?? null,
      after: document,
    });
    await new PgOutboxAppender(tx).append(
      createEvent(ctx, 'config.changed', {
        objectId: row.id,
        kind,
        key,
        draftVersion: row.draftVersion,
      }),
    );
    return { ...summary(row), state: 'draft', version: row.draftVersion, document };
  }

  /** Copies the draft into the published version. The draft is validated again so a stale one never goes live. */
  async publish(
    ctx: TenantContext,
    kind: ConfigObjectKind,
    key: string,
  ): Promise<ConfigObjectView> {
    this.requirePublisher(ctx);
    return tenantScope(this.database.db, ctx, async (tx) => {
      const repo = new ConfigObjectRepository(tx, ctx.tenantId);
      const current = await repo.byKey(kind, key);
      if (!current) throw new NotFoundError(this.label(kind), key);
      if (current.publishedVersion === current.draftVersion)
        throw new ConflictError(`${this.label(kind)} ${key} has no unpublished changes`, {
          publishedVersion: current.publishedVersion,
        });
      const document = this.validate(kind, key, current.draft);
      refuseHiddenWidgetTypes(document, await tenantContributions(tx, ctx.tenantId, this.modules));
      const row = await repo.publish(current.id, current.draftVersion);
      if (!row)
        throw new ConflictError(`${this.label(kind)} ${key} was changed by someone else`, {
          currentVersion: current.draftVersion,
        });
      await repo.appendVersion({
        objectId: row.id,
        version: row.draftVersion,
        state: 'published',
        document,
        actorType: ctx.actorType,
        actorId: ctx.actorId,
      });
      await this.recordPublish(tx, ctx, 'config.publish', row, current.published);
      return { ...summary(row), state: 'published', version: row.draftVersion, document };
    });
  }

  /** Makes an older version's document the published one and the new draft, as a new version. */
  async rollback(
    ctx: TenantContext,
    kind: ConfigObjectKind,
    key: string,
    body: unknown,
  ): Promise<ConfigObjectView> {
    this.requirePublisher(ctx);
    const parsed = rollbackBodySchema.safeParse(body);
    if (!parsed.success)
      throw new ValidationError('Invalid rollback request', issuesOf(parsed.error));
    const { version } = parsed.data;
    return tenantScope(this.database.db, ctx, async (tx) => {
      const repo = new ConfigObjectRepository(tx, ctx.tenantId);
      const current = await repo.byKey(kind, key);
      if (!current) throw new NotFoundError(this.label(kind), key);
      const target = await repo.versionOf(current.id, version);
      if (!target) throw new NotFoundError(`Version ${version} of ${this.label(kind)}`, key);
      const document = this.validate(kind, key, target.document);
      const row = await repo.replace(current.id, current.draftVersion, {
        name: nameOf(document),
        document,
      });
      if (!row)
        throw new ConflictError(`${this.label(kind)} ${key} was changed by someone else`, {
          currentVersion: current.draftVersion,
        });
      await repo.appendVersion({
        objectId: row.id,
        version: row.draftVersion,
        state: 'rolled_back',
        document,
        sourceVersion: version,
        actorType: ctx.actorType,
        actorId: ctx.actorId,
      });
      await this.recordPublish(tx, ctx, 'config.rollback', row, current.published);
      return { ...summary(row), state: 'published', version: row.draftVersion, document };
    });
  }

  async history(
    ctx: TenantContext,
    kind: ConfigObjectKind,
    key: string,
  ): Promise<ConfigVersionView[]> {
    if (!this.canPreview(ctx))
      throw new ForbiddenError('Missing permission pages.preview', {
        permission: 'pages.preview',
        tenantId: ctx.tenantId,
      });
    return tenantScope(this.database.db, ctx, async (tx) => {
      const repo = new ConfigObjectRepository(tx, ctx.tenantId);
      const row = await repo.byKey(kind, key);
      if (!row) throw new NotFoundError(this.label(kind), key);
      return (await repo.history(row.id)).map(versionView);
    });
  }

  async remove(ctx: TenantContext, kind: ConfigObjectKind, key: string): Promise<void> {
    this.registry.require(ctx, 'pages.edit');
    await tenantScope(this.database.db, ctx, async (tx) => {
      const repo = new ConfigObjectRepository(tx, ctx.tenantId);
      const current = await repo.byKey(kind, key);
      if (!current) throw new NotFoundError(this.label(kind), key);
      await repo.delete(current.id);
      await new PgAuditWriter(tx).write(ctx, {
        action: 'config.delete',
        targetType: 'config_object',
        targetId: current.id,
        before: { draft: current.draft, published: current.published },
      });
      await new PgOutboxAppender(tx).append(
        createEvent(ctx, 'config.deleted', { objectId: current.id, kind, key }),
      );
    });
  }

  /**
   * Seeds a module's default pages and menus as drafts for the scoped tenant, inside the caller's
   * transaction (R6.3). Each document is validated exactly as a human save is; nothing is published.
   * An object whose key the tenant already uses is left untouched and reported as `exists`. Each
   * seeded object gets its draft history row, an audit row and a `config.changed` event.
   */
  async seedModuleDrafts(
    tx: TenantTransaction,
    ctx: TenantContext,
    manifest: ModuleManifest,
  ): Promise<SeededObject[]> {
    const repo = new ConfigObjectRepository(tx, ctx.tenantId);
    const contributions: [ConfigObjectKind, { key: string }][] = [
      ...(manifest.pages ?? []).map((p): [ConfigObjectKind, { key: string }] => ['page', p]),
      ...(manifest.menus ?? []).map((m): [ConfigObjectKind, { key: string }] => ['menu', m]),
    ];
    const seeded: SeededObject[] = [];
    for (const [kind, contribution] of contributions) {
      const document = this.validate(kind, contribution.key, contribution);
      const existing = await repo.byKey(kind, document.key);
      if (existing) {
        seeded.push({ kind, key: document.key, outcome: 'exists', objectId: existing.id });
        continue;
      }
      const row = await repo.insert({
        kind,
        key: document.key,
        name: nameOf(document),
        draft: document,
        moduleKey: manifest.key,
      });
      await repo.appendVersion({
        objectId: row.id,
        version: row.draftVersion,
        state: 'draft',
        document,
        actorType: ctx.actorType,
        actorId: ctx.actorId,
      });
      await new PgAuditWriter(tx).write(ctx, {
        action: 'config.seed',
        targetType: 'config_object',
        targetId: row.id,
        after: { module: manifest.key, document },
      });
      await new PgOutboxAppender(tx).append(
        createEvent(ctx, 'config.changed', {
          objectId: row.id,
          kind,
          key: document.key,
          draftVersion: row.draftVersion,
        }),
      );
      seeded.push({ kind, key: document.key, outcome: 'seeded', objectId: row.id });
    }
    return seeded;
  }

  /**
   * Dry-run validation of a document exactly as a draft save checks it, without writing anything:
   * for configuration proposals (Spec 06, R6.11). Returns the parsed document or the issues.
   */
  checkDraft(
    kind: ConfigObjectKind,
    body: unknown,
  ): { ok: true; document: ConfigObject } | { ok: false; issues: Issue[] } {
    const key =
      body !== null && typeof body === 'object' && 'key' in body && typeof body.key === 'string'
        ? body.key
        : '';
    try {
      return { ok: true, document: this.validate(kind, key, body) };
    } catch (e) {
      if (!(e instanceof ValidationError)) throw e;
      const issues = (e.details?.['issues'] ?? []) as Issue[];
      return { ok: false, issues: issues.length > 0 ? issues : [{ path: '', message: e.message }] };
    }
  }

  /** Schema, registered permission keys, and each widget's options (R1.31). */
  private validate(kind: ConfigObjectKind, key: string, body: unknown): ConfigObject {
    const parsed = SCHEMAS[kind].safeParse(body);
    if (!parsed.success)
      throw new ValidationError(
        `Invalid ${this.label(kind).toLowerCase()}`,
        issuesOf(parsed.error),
      );
    const document: ConfigObject = parsed.data;
    if (document.key !== key)
      throw new ValidationError(
        `The key of a ${this.label(kind).toLowerCase()} must match the URL`,
        [{ path: 'key', message: `expected ${key}` }],
      );
    const permissions: [string, string][] = [];
    if (document.kind === 'page') permissions.push(['permission', document.permission]);
    if (document.kind === 'menu') collectMenuPermissions(document.items, 'items', permissions);
    const unknown = permissions
      .filter(([, permission]) => !this.registry.isRegistered(permission))
      .map(([path, permission]): Issue => ({ path, message: `${permission} is not registered` }));
    if (unknown.length > 0) throw new ValidationError('Unknown permission', unknown);
    if (document.kind === 'page') {
      const widgetIssues = document.widgets.flatMap((widget, i) =>
        this.validateWidgetOptions(widget.type, widget.options, widget.query).map(
          (issue): Issue => ({
            path: issue.path ? `widgets.${i}.${issue.path}` : `widgets.${i}`,
            message: issue.message,
          }),
        ),
      );
      if (widgetIssues.length > 0) throw new ValidationError('Invalid widget', widgetIssues);
    }
    return document;
  }

  private async recordPublish(
    tx: TenantTransaction,
    ctx: TenantContext,
    action: 'config.publish' | 'config.rollback',
    row: ConfigObjectRow,
    before: ConfigObject | null,
  ): Promise<void> {
    await new PgAuditWriter(tx).write(ctx, {
      action,
      targetType: 'config_object',
      targetId: row.id,
      before,
      after: row.published,
    });
    const outbox = new PgOutboxAppender(tx);
    const payload = {
      objectId: row.id,
      kind: row.kind,
      key: row.key,
      publishedVersion: row.publishedVersion,
    };
    if (action === 'config.rollback')
      await outbox.append(
        createEvent(ctx, 'config.changed', { ...payload, draftVersion: row.draftVersion }),
      );
    await outbox.append(createEvent(ctx, 'config.published', payload));
  }

  /** A page is served only to callers holding its own permission, whatever URL they use (R1.35). */
  private requirePagePermission(ctx: TenantContext, permission: string): void {
    if (!this.registry.isRegistered(permission))
      throw new ForbiddenError(`Missing permission ${permission}`, {
        permission,
        tenantId: ctx.tenantId,
      });
    this.registry.require(ctx, permission);
  }

  /**
   * The menu as the caller may see it (R1.35). A tenant's own menu also carries, after its own
   * items, the items of the published menus seeded by the tenant's enabled modules (Spec 06, R6.2):
   * seeding never overwrites a tenant menu, so this is how an enabled module's entries reach the
   * portal navigation. An item whose page the menu already links is not repeated, and a disabled
   * module's menu contributes nothing.
   */
  private async visibleMenu(
    ctx: TenantContext,
    repo: ConfigObjectRepository,
    menu: Extract<ConfigObject, { kind: 'menu' }>,
    contributions: TenantContributions,
    withModuleMenus: boolean,
  ): Promise<ConfigObject> {
    let items = menu.items;
    if (withModuleMenus) {
      const linked = new Set(items.flatMap((item) => (item.pageKey ? [item.pageKey] : [])));
      for (const row of await repo.list('menu')) {
        if (row.moduleKey === null || !contributions.servesObjectOf(row.moduleKey)) continue;
        if (row.published?.kind !== 'menu') continue;
        for (const item of row.published.items) {
          if (item.pageKey && linked.has(item.pageKey)) continue;
          if (item.pageKey) linked.add(item.pageKey);
          items = [...items, item];
        }
      }
    }
    const pages = new Map<string, string>();
    for (const page of await repo.list('page')) {
      // Entries pointing at a disabled module's page disappear with the page (R6.4).
      if (page.published?.kind === 'page' && contributions.servesObjectOf(page.moduleKey))
        pages.set(page.key, page.published.permission);
    }
    const visible = visibleMenuItems(items, {
      holds: (permission) => this.holds(ctx, permission),
      pageVisible: (pageKey) => {
        const permission = pages.get(pageKey);
        return permission !== undefined && this.holds(ctx, permission);
      },
    });
    return { ...menu, items: visible };
  }

  /** `pages.publish`, and never an AI actor: AI output is published only by a person (R6.16). */
  private requirePublisher(ctx: TenantContext): void {
    if (ctx.actorType === 'ai')
      throw new ForbiddenError('Configuration is never published by AI', {
        permission: 'pages.publish',
        tenantId: ctx.tenantId,
      });
    this.registry.require(ctx, 'pages.publish');
  }

  private canPreview(ctx: TenantContext): boolean {
    return this.registry.has(ctx, 'pages.preview') || this.registry.has(ctx, 'pages.edit');
  }

  private holds(ctx: TenantContext, permission: string): boolean {
    return this.registry.isRegistered(permission) && this.registry.has(ctx, permission);
  }

  private label(kind: ConfigObjectKind, state?: ConfigState): string {
    const noun = {
      page: 'Page',
      menu: 'Menu',
      filter_set: 'Filter set',
      fx_rates: 'Rate table',
    }[kind];
    return state === 'published' ? `Published ${noun.toLowerCase()}` : noun;
  }
}

function issuesOf(error: z.ZodError): Issue[] {
  return error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
}
