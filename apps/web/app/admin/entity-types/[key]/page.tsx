import { jsonSchemaOf } from '@tessera/schemas';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/admin/action-button';
import { EntityTypeEditor } from '@/components/admin/forms/entity-type-form';
import { SchemaOutline } from '@/components/admin/schema-outline';
import { tenantGate } from '@/components/admin/tenant-gate';
import { adminGet, adminGetOptional } from '@/lib/admin/api';
import type { EntityTypeDoc } from '@/lib/admin/entity-type-form';
import { adminSession } from '@/lib/admin/session';
import type { EntityTypeView } from '@/lib/admin/types';
import { TitleBar } from '@/components/admin/shell/title-bar';

export default async function EntityTypePage({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const session = await adminSession();
  const gate = tenantGate(session, ['entity_types.manage']);
  if (gate) return gate;
  const [type, entityTypes] = await Promise.all([
    adminGetOptional<EntityTypeView>(`/entity-types/${encodeURIComponent(key)}`),
    adminGet<EntityTypeView[]>('/entity-types'),
  ]);
  if (!type) notFound();
  return (
    <>
      <TitleBar
        title={
          <>
            Entity type {type.key} <small>(version {type.version})</small>
          </>
        }
        breadcrumb={[
          { label: 'Model' },
          { label: 'Entity types', href: '/admin/entity-types' },
          { label: type.key },
        ]}
        actions={
          <>
            <Link href={`/admin/uploads/${encodeURIComponent(type.key)}`}>Uploads and mapping</Link>
            <Link href={`/admin/records/${encodeURIComponent(type.key)}`}>Records and lineage</Link>
          </>
        }
      />
      <EntityTypeEditor
        key={type.version}
        mode="edit"
        entityTypes={entityTypes.map((t) => ({ key: t.key, name: t.definition.name }))}
        initialValue={type.definition as EntityTypeDoc}
        method="PUT"
        path={`/entity-types/${encodeURIComponent(type.key)}?version=${type.version}`}
        testId="entity-type-editor"
        jsonHelp={<SchemaOutline schema={jsonSchemaOf('entityType')} title="Entity type schema" />}
      />
      <h2>Archive</h2>
      <ActionButton
        label="Archive entity type"
        method="DELETE"
        path={`/entity-types/${encodeURIComponent(type.key)}`}
        confirmText={`Archive ${type.key}? Its records stay but the type leaves the lists.`}
        secondary
        nextHref="/admin/entity-types"
      />
    </>
  );
}
