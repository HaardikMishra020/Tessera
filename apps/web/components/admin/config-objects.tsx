import { jsonSchemaOf } from '@tessera/schemas';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { adminGet, adminGetOptional } from '@/lib/admin/api';
import { authorLabel } from '@/lib/admin/assistant';
import { hasPermission, portalUrl, type AdminSession } from '@/lib/admin/session';
import type {
  ConfigKindSegment,
  ConfigObjectSummary,
  ConfigObjectView,
  ConfigVersionView,
} from '@/lib/admin/types';
import { loadUserNames } from '@/lib/admin/user-names';
import { ActionButton } from './action-button';
import styles from './admin.module.css';
import { JsonEditorForm } from './json-editor-form';
import { SchemaOutline } from './schema-outline';

/**
 * Server components for pages and menus (R1.30, R1.32, R1.36): list with draft and published
 * versions, a JSON form for the draft, publish, history with rollback, and a preview link to the
 * portal. Filter sets share the API but have no screen in this increment.
 */

const KINDS: Record<
  ConfigKindSegment,
  { singular: string; schema: 'page' | 'menu'; starter: unknown }
> = {
  pages: {
    singular: 'page',
    schema: 'page',
    starter: {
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
    },
  },
  menus: {
    singular: 'menu',
    schema: 'menu',
    starter: { kind: 'menu', key: 'main', items: [{ label: 'Overview', pageKey: 'overview' }] },
  },
};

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
      <h1>{kind === 'pages' ? 'Pages' : 'Menus'}</h1>
      <p>
        <Link href={`/admin/${kind}/new`}>Create a {meta.singular}</Link>
        {kind === 'pages' ? (
          <>
            {' · '}
            <Link href="/admin/pages/new/build" data-testid="pages-new-build">
              New page from blank
            </Link>
          </>
        ) : null}
      </p>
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

export function ConfigObjectNew({ kind }: { kind: ConfigKindSegment }) {
  const meta = KINDS[kind];
  return (
    <>
      <h1>Create a {meta.singular}</h1>
      <p>Saving creates the draft under the document&apos;s key; publish it from its page.</p>
      <JsonEditorForm
        initialValue={meta.starter}
        method="PUT"
        path={`/config/${kind}/{key}?version=0`}
        submitLabel="Save draft"
        testId="config-editor"
        nextHref={`/admin/${kind}/{key}`}
      >
        <SchemaOutline schema={jsonSchemaOf(meta.schema)} title={`${meta.singular} schema`} />
      </JsonEditorForm>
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
  const canPublish = hasPermission(session, 'pages.publish');
  const unpublishedChanges = draft.publishedVersion !== draft.draftVersion;
  return (
    <>
      <h1>
        {meta.singular} {draft.key}
      </h1>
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
      <JsonEditorForm
        key={draft.draftVersion}
        initialValue={draft.document}
        method="PUT"
        path={`${base}?version=${draft.draftVersion}`}
        submitLabel="Save draft"
        testId="config-editor"
      >
        <SchemaOutline schema={jsonSchemaOf(meta.schema)} title={`${meta.singular} schema`} />
      </JsonEditorForm>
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
