import { jsonSchemaOf, type SchemaName } from '@tessera/schemas';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { adminGet, adminGetOptional } from '@/lib/admin/api';
import { authorLabel } from '@/lib/admin/assistant';
import {
  definitionOptions,
  keyedOptions,
  todayIso,
  type PickerOption,
} from '@/lib/admin/config-object-forms';
import { hasPermission, portalUrl, type AdminSession } from '@/lib/admin/session';
import type {
  ConfigKindSegment,
  ConfigObjectSummary,
  ConfigObjectView,
  ConfigVersionView,
  DefinitionView,
} from '@/lib/admin/types';
import { loadUserNames } from '@/lib/admin/user-names';
import { ActionButton } from './action-button';
import styles from './admin.module.css';
import { ConfigObjectEditor } from './forms/config-object-editor';
import { JsonEditorForm } from './json-editor-form';
import { SchemaOutline } from './schema-outline';
import { TitleBar } from './shell/title-bar';

/**
 * Server components for pages, menus, filter sets and FX rate tables (R1.30, R1.32, R1.36): list
 * with draft and published versions, an editor for the draft, publish, history with rollback, and
 * for pages a preview link to the portal. Pages keep the JSON editor beside their visual builder;
 * the other kinds are edited by form with a JSON tab (Spec 09, R9.1, R9.14 to R9.16).
 */

interface KindMeta {
  title: string;
  singular: string;
  /** The registered schema whose outline is shown under the JSON editor, when there is one. */
  schema: SchemaName | null;
  /** The import screen's member for this kind (Spec 09, R9.26). */
  importMember: string;
  starter: () => unknown;
}

const KINDS: Record<ConfigKindSegment, KindMeta> = {
  pages: {
    title: 'Pages',
    singular: 'page',
    schema: 'page',
    importMember: 'pages',
    starter: () => ({
      kind: 'page',
      key: 'overview',
      title: 'Overview',
      permission: 'pages.view',
      filters: [],
      layout: { columns: 12 },
      widgets: [
        {
          type: 'kpi',
          x: 0,
          y: 0,
          w: 4,
          h: 2,
          query: { metrics: ['total_amount'], dimensions: [] },
          options: { title: 'Total amount' },
        },
      ],
    }),
  },
  menus: {
    title: 'Menus',
    singular: 'menu',
    schema: 'menu',
    importMember: 'menus',
    starter: () => ({ kind: 'menu', key: '', items: [{ label: '' }] }),
  },
  'filter-sets': {
    title: 'Filter sets',
    singular: 'filter set',
    schema: null,
    importMember: 'filterSets',
    starter: () => ({
      kind: 'filter_set',
      key: '',
      name: '',
      filters: [{ dimension: '', type: 'in', label: '' }],
    }),
  },
  'fx-rates': {
    title: 'FX rate tables',
    singular: 'FX rate table',
    schema: 'fxRates',
    importMember: 'fxRates',
    starter: () => ({
      kind: 'fx_rates',
      key: '',
      name: '',
      baseCurrency: 'GBP',
      rates: [{ currency: '', validFrom: todayIso(), rate: '' }],
    }),
  },
};

/** A picker list the caller may not be allowed to read becomes an empty list, not an error page. */
async function optionsOrEmpty(load: () => Promise<PickerOption[]>): Promise<PickerOption[]> {
  try {
    return await load();
  } catch {
    return [];
  }
}

/** The picker data a kind's form needs, fetched here so the form fetches nothing on load. */
async function pickerData(
  kind: ConfigKindSegment,
): Promise<{ pages?: PickerOption[]; dimensions?: PickerOption[] }> {
  if (kind === 'menus')
    return {
      pages: await optionsOrEmpty(async () =>
        keyedOptions(await adminGet<ConfigObjectSummary[]>('/config/pages')),
      ),
    };
  if (kind === 'filter-sets')
    return {
      dimensions: await optionsOrEmpty(async () =>
        definitionOptions(await adminGet<DefinitionView[]>('/semantic/definitions/dimensions')),
      ),
    };
  return {};
}

function schemaOutline(meta: KindMeta) {
  return meta.schema ? (
    <SchemaOutline schema={jsonSchemaOf(meta.schema)} title={`${meta.singular} schema`} />
  ) : null;
}

export async function ConfigObjectList({
  kind,
  session,
}: {
  kind: ConfigKindSegment;
  session: AdminSession;
}) {
  const meta = KINDS[kind];
  const objects = await adminGet<ConfigObjectSummary[]>(`/config/${kind}`);
  return (
    <>
      <TitleBar
        title={meta.title}
        breadcrumb={[{ label: 'Dashboards' }, { label: meta.title }]}
        actions={
          <>
            {kind !== 'pages' ? (
              <Link
                href={`/admin/import?kind=${meta.importMember}`}
                className={`${styles.button} ${styles.secondary}`}
                data-testid={`${kind}-import`}
              >
                Import JSON
              </Link>
            ) : null}
            {kind === 'pages' ? (
              <Link
                href="/admin/pages/new/build"
                className={`${styles.button} ${styles.secondary}`}
                data-testid="pages-new-build"
              >
                New page from blank
              </Link>
            ) : null}
            <Link href={`/admin/${kind}/new`} className={styles.button}>
              Create a {meta.singular}
            </Link>
          </>
        }
      />
      <table className={styles.table} data-testid={`${kind}-list`}>
        <thead>
          <tr>
            <th>Key</th>
            <th>Name</th>
            <th>Draft version</th>
            <th>Published version</th>
            <th>Updated</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {objects.map((o) => (
            <tr key={o.key} data-testid={`${kind}-${o.key}`}>
              <td>
                <Link href={`/admin/${kind}/${encodeURIComponent(o.key)}`}>{o.key}</Link>
              </td>
              <td>{o.name}</td>
              <td>{o.draftVersion}</td>
              <td data-testid={`${kind}-${o.key}-published`}>
                {o.publishedVersion ?? 'not published'}
              </td>
              <td>{o.updatedAt.slice(0, 19).replace('T', ' ')}</td>
              <td>
                {kind === 'pages' ? (
                  <>
                    <Link
                      href={`/admin/pages/${encodeURIComponent(o.key)}/build`}
                      data-testid={`pages-${o.key}-build`}
                    >
                      Build
                    </Link>
                    {' · '}
                    <a href={portalUrl(session, `/${encodeURIComponent(o.key)}?preview=1`)}>
                      Preview
                    </a>
                  </>
                ) : null}
              </td>
            </tr>
          ))}
          {objects.length === 0 ? (
            <tr>
              <td colSpan={6}>None yet.</td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </>
  );
}

export async function ConfigObjectNew({ kind }: { kind: ConfigKindSegment }) {
  const meta = KINDS[kind];
  const editor = {
    method: 'PUT' as const,
    path: `/config/${kind}/{key}?version=0`,
    submitLabel: 'Save draft',
    testId: 'config-editor',
    nextHref: `/admin/${kind}/{key}`,
  };
  return (
    <>
      <TitleBar
        title={`Create a ${meta.singular}`}
        breadcrumb={[
          { label: 'Dashboards' },
          { label: meta.title, href: `/admin/${kind}` },
          { label: 'New' },
        ]}
        description="Saving creates the draft under the document's key; publish it from its page."
      />
      {kind === 'pages' ? (
        <JsonEditorForm initialValue={meta.starter()} {...editor}>
          {schemaOutline(meta)}
        </JsonEditorForm>
      ) : (
        <ConfigObjectEditor
          kind={kind}
          initialValue={meta.starter()}
          {...editor}
          {...await pickerData(kind)}
          jsonHelp={schemaOutline(meta)}
        />
      )}
    </>
  );
}

export async function ConfigObjectEdit({
  kind,
  objectKey,
  session,
}: {
  kind: ConfigKindSegment;
  objectKey: string;
  session: AdminSession;
}) {
  const meta = KINDS[kind];
  const base = `/config/${kind}/${encodeURIComponent(objectKey)}`;
  const draft = await adminGetOptional<ConfigObjectView>(`${base}?state=draft`);
  if (!draft) notFound();
  const history = await adminGet<ConfigVersionView[]>(`${base}/history`);
  const names = await loadUserNames(session);
  const picker = kind === 'pages' ? {} : await pickerData(kind);
  const canPublish = hasPermission(session, 'pages.publish');
  const unpublishedChanges = draft.publishedVersion !== draft.draftVersion;
  return (
    <>
      <TitleBar
        title={`${meta.singular} ${draft.key}`}
        breadcrumb={[
          { label: 'Dashboards' },
          { label: meta.title, href: `/admin/${kind}` },
          { label: draft.key },
        ]}
      />
      <p className={styles.status} data-testid="config-versions">
        Draft version {draft.draftVersion}; published version {draft.publishedVersion ?? 'none'}
        {unpublishedChanges ? ' (the draft has unpublished changes)' : ''}.
        {kind === 'pages' ? (
          <>
            {' '}
            <Link
              href={`/admin/pages/${encodeURIComponent(draft.key)}/build`}
              data-testid="build-link"
            >
              Open in the builder
            </Link>
            {' · '}
            <a
              href={portalUrl(session, `/${encodeURIComponent(draft.key)}?preview=1`)}
              data-testid="preview-link"
            >
              Preview the draft in the portal
            </a>
            {draft.publishedVersion !== null ? (
              <>
                {' · '}
                <a href={portalUrl(session, `/${encodeURIComponent(draft.key)}`)}>
                  Open the published page
                </a>
              </>
            ) : null}
          </>
        ) : null}
      </p>
      <div className={styles.actions}>
        {canPublish ? (
          <ActionButton
            label="Publish draft"
            method="POST"
            path={`${base}/publish`}
            testId="publish"
            successText={`Published version ${draft.draftVersion}.`}
          />
        ) : null}
        <ActionButton
          label={`Delete ${meta.singular}`}
          method="DELETE"
          path={base}
          confirmText={`Delete ${draft.key} and its history?`}
          secondary
          nextHref={`/admin/${kind}`}
        />
      </div>
      <h2>Draft</h2>
      {kind === 'pages' ? (
        <JsonEditorForm
          key={draft.draftVersion}
          initialValue={draft.document}
          method="PUT"
          path={`${base}?version=${draft.draftVersion}`}
          submitLabel="Save draft"
          testId="config-editor"
        >
          {schemaOutline(meta)}
        </JsonEditorForm>
      ) : (
        <ConfigObjectEditor
          key={draft.draftVersion}
          kind={kind}
          initialValue={draft.document}
          method="PUT"
          path={`${base}?version=${draft.draftVersion}`}
          submitLabel="Save draft"
          testId="config-editor"
          keyReadOnly
          {...picker}
          jsonHelp={schemaOutline(meta)}
        />
      )}
      <h2>History</h2>
      <table className={styles.table} data-testid="config-history">
        <thead>
          <tr>
            <th>Version</th>
            <th>State</th>
            <th>Author</th>
            <th>When</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {history.map((v) => (
            <tr key={`${v.version}-${v.state}-${v.createdAt}`}>
              <td>{v.version}</td>
              <td>
                {v.state}
                {v.sourceVersion !== null ? ` (from ${v.sourceVersion})` : ''}
              </td>
              <td data-testid={`config-history-author-${v.version}`}>
                {authorLabel(v.author, names)}
                {v.author.generationId ? (
                  <>
                    {' '}
                    <Link href={`/admin/approvals/${encodeURIComponent(v.author.generationId)}`}>
                      Open the proposal
                    </Link>
                  </>
                ) : null}
              </td>
              <td>{v.createdAt.slice(0, 19).replace('T', ' ')}</td>
              <td>
                {canPublish && v.version !== draft.publishedVersion ? (
                  <ActionButton
                    label="Roll back to this version"
                    method="POST"
                    path={`${base}/rollback`}
                    body={{ version: v.version }}
                    secondary
                    testId={`rollback-${v.version}`}
                    successText={`Version ${v.version} is published again as a new version.`}
                  />
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
