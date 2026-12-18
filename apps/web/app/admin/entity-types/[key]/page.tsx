import { jsonSchemaOf } from '@tessera/schemas';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/admin/action-button';
import { JsonEditorForm } from '@/components/admin/json-editor-form';
import { SchemaOutline } from '@/components/admin/schema-outline';
import { tenantGate } from '@/components/admin/tenant-gate';
import { adminGetOptional } from '@/lib/admin/api';
import { adminSession } from '@/lib/admin/session';
import type { EntityTypeView } from '@/lib/admin/types';

export default async function EntityTypePage({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const session = await adminSession();
  const gate = tenantGate(session, ['entity_types.manage']);
  if (gate) return gate;
  const type = await adminGetOptional<EntityTypeView>(`/entity-types/${encodeURIComponent(key)}`);
  if (!type) notFound();
  return (
    <>
      <h1>
        Entity type {type.key} <small>(version {type.version})</small>
      </h1>
      <p>
        <Link href={`/admin/uploads/${encodeURIComponent(type.key)}`}>Uploads and mapping</Link>
        {' · '}
        <Link href={`/admin/records/${encodeURIComponent(type.key)}`}>Records and lineage</Link>
      </p>
      <JsonEditorForm
        key={type.version}
        initialValue={type.definition}
        method="PUT"
        path={`/entity-types/${encodeURIComponent(type.key)}?version=${type.version}`}
        testId="entity-type-editor"
      >
        <SchemaOutline schema={jsonSchemaOf('entityType')} title="Entity type schema" />
      </JsonEditorForm>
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
