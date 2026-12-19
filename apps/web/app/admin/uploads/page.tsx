import Link from 'next/link';
import styles from '@/components/admin/admin.module.css';
import { tenantGate } from '@/components/admin/tenant-gate';
import { adminGet } from '@/lib/admin/api';
import { adminSession } from '@/lib/admin/session';
import type { EntityTypeView } from '@/lib/admin/types';
import { TitleBar } from '@/components/admin/shell/title-bar';

/** Pick the entity type to upload into; each has one upload source and one mapping. */
export default async function UploadsPage() {
  const session = await adminSession();
  const gate = tenantGate(session, ['records.upload', 'sources.manage']);
  if (gate) return gate;
  const types = await adminGet<EntityTypeView[]>('/entity-types');
  return (
    <>
      <TitleBar
        title="Uploads"
        breadcrumb={[{ label: 'Data' }, { label: 'Uploads' }]}
        description="Choose the entity type to upload files into and to map their columns for."
      />
      <div className={styles.tableWrap}>
        <table className={styles.table} data-testid="upload-targets">
          <thead>
            <tr>
              <th>Entity type</th>
              <th>Fields</th>
            </tr>
          </thead>
          <tbody>
            {types.map((t) => (
              <tr key={t.id}>
                <td>
                  <Link
                    href={`/admin/uploads/${encodeURIComponent(t.key)}`}
                    data-testid={`upload-target-${t.key}`}
                  >
                    {t.definition.name} ({t.key})
                  </Link>
                </td>
                <td>{t.definition.fields.map((f) => f.key).join(', ')}</td>
              </tr>
            ))}
            {types.length === 0 ? (
              <tr>
                <td colSpan={2}>
                  No entity types yet. <Link href="/admin/entity-types/new">Create one</Link> first.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </>
  );
}
