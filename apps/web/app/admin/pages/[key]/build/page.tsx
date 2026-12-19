import '@/app/(portal)/portal.css';
import { pageSchema } from '@tessera/schemas';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import styles from '@/components/admin/admin.module.css';
import { Builder } from '@/components/admin/builder/builder';
import { tenantGate } from '@/components/admin/tenant-gate';
import { adminGetOptional } from '@/lib/admin/api';
import { loadBuilderContext } from '@/lib/admin/builder-context';
import { adminSession } from '@/lib/admin/session';
import type { ConfigObjectView } from '@/lib/admin/types';
import { TitleBar } from '@/components/admin/shell/title-bar';

/**
 * `/admin/pages/<key>/build` (Spec 04, R4.1): the page's draft in the visual builder. The portal
 * stylesheet is loaded so widgets on the canvas look as they do in the portal. A draft that no
 * longer passes `pageSchema` is sent back to the JSON editor, which shows the issues.
 */
export default async function BuildPagePage({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const session = await adminSession();
  const gate = tenantGate(session, ['pages.edit']);
  if (gate) return gate;
  const draft = await adminGetOptional<ConfigObjectView>(
    `/config/pages/${encodeURIComponent(key)}?state=draft`,
  );
  if (!draft) notFound();
  const parsed = pageSchema.safeParse(draft.document);
  if (!parsed.success) {
    return (
      <>
        <TitleBar
          title={`Build page ${draft.key}`}
          breadcrumb={[
            { label: 'Dashboards' },
            { label: 'Pages', href: '/admin/pages' },
            { label: draft.key, href: `/admin/pages/${encodeURIComponent(draft.key)}` },
            { label: 'Build' },
          ]}
        />
        <div className={styles.alert} role="alert" data-testid="builder-invalid">
          The draft does not pass the page schema, so it cannot open in the builder:
          <ul>
            {parsed.error.issues.map((issue, i) => (
              <li key={i}>
                {issue.path.map(String).join('.') || 'document'}: {issue.message}
              </li>
            ))}
          </ul>
        </div>
        <p>
          <Link href={`/admin/pages/${encodeURIComponent(draft.key)}`}>
            Fix it in the JSON editor
          </Link>
        </p>
      </>
    );
  }
  const context = await loadBuilderContext(session);
  return (
    <Builder
      initialDocument={parsed.data}
      draftVersion={draft.draftVersion}
      publishedVersion={draft.publishedVersion}
      {...context}
    />
  );
}
