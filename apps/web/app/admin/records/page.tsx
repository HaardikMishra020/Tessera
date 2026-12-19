import Link from 'next/link';
import styles from '@/components/admin/admin.module.css';
import { tenantGate } from '@/components/admin/tenant-gate';
import { adminGet } from '@/lib/admin/api';
import { adminSession } from '@/lib/admin/session';
import type { EntityTypeView } from '@/lib/admin/types';
import { TitleBar } from '@/components/admin/shell/title-bar';

/** Pick the entity type whose records, and their lineage, to browse (R2.24). */
export default async function RecordsIndexPage() {
  const session = await adminSession();
  const gate = tenantGate(session, ['semantic.query']);
  if (gate) return gate;
  const types = await adminGet<EntityTypeView[]>('/entity-types');
  return (
    <>
      <TitleBar
        title="Records"
        breadcrumb={[{ label: 'Data' }, { label: 'Records' }]}
        description="Choose an entity type to browse its records and see where each one came from."
      />
      <div className={styles.tableWrap}>
        <table className={styles.table} data-testid="record-types">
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
                    href={`/admin/records/${encodeURIComponent(t.key)}`}
                    data-testid={`record-type-${t.key}`}
                  >
                    {t.definition.name} ({t.key})
                  </Link>
                </td>
                <td>{t.definition.fields.map((f) => f.key).join(', ')}</td>
              </tr>
            ))}
            {types.length === 0 ? (
              <tr>
                <td colSpan={2}>No entity types yet.</td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </>
  );
}
