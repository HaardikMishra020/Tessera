import Link from 'next/link';
import styles from '@/components/admin/admin.module.css';
import { tenantGate } from '@/components/admin/tenant-gate';
import { adminGet } from '@/lib/admin/api';
import { adminSession } from '@/lib/admin/session';
import type { EntityTypeView } from '@/lib/admin/types';

export default async function EntityTypesPage() {
  const session = await adminSession();
  const gate = tenantGate(session, ['entity_types.manage']);
  if (gate) return gate;
  const types = await adminGet<EntityTypeView[]>('/entity-types');
  return (
    <>
      <h1>Entity types</h1>
      <p>
        <Link href="/admin/entity-types/new">Create an entity type</Link>
        {' · '}
        <Link href="/admin/import?kind=entityTypes" data-testid="entity-types-import">
          Import JSON
        </Link>
      </p>
      <table className={styles.table} data-testid="entity-type-list">
        <thead>
          <tr>
            <th>Key</th>
            <th>Name</th>
            <th>Fields</th>
            <th>Version</th>
            <th>Updated</th>
          </tr>
        </thead>
        <tbody>
          {types.map((t) => (
            <tr key={t.id} data-testid={`entity-type-${t.key}`}>
              <td>
                <Link href={`/admin/entity-types/${encodeURIComponent(t.key)}`}>{t.key}</Link>
              </td>
              <td>{t.definition.name}</td>
              <td>{t.definition.fields.map((f) => f.key).join(', ')}</td>
              <td>{t.version}</td>
              <td>{t.updatedAt.slice(0, 19).replace('T', ' ')}</td>
            </tr>
          ))}
          {types.length === 0 ? (
            <tr>
              <td colSpan={5}>No entity types yet.</td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </>
  );
}
