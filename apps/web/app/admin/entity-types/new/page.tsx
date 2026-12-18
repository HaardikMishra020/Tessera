import { jsonSchemaOf } from '@tessera/schemas';
import { EntityTypeCreateForm } from '@/components/admin/entity-type-create-form';
import { JsonEditorForm } from '@/components/admin/json-editor-form';
import { SchemaOutline } from '@/components/admin/schema-outline';
import { tenantGate } from '@/components/admin/tenant-gate';
import { adminGet } from '@/lib/admin/api';
import { adminSession } from '@/lib/admin/session';
import type { ArchetypeView } from '@/lib/admin/types';

const STARTER = {
  key: 'example',
  name: 'Example',
  fields: [
    { key: 'reference', name: 'Reference', type: 'text', required: true },
    { key: 'occurred_at', name: 'Date', type: 'date' },
    { key: 'amount', name: 'Amount', type: 'money', currency: 'GBP' },
    { key: 'category', name: 'Category', type: 'category' },
  ],
  naturalKey: ['reference'],
  timeField: 'occurred_at',
};

export default async function NewEntityTypePage() {
  const session = await adminSession();
  const gate = tenantGate(session, ['entity_types.manage']);
  if (gate) return gate;
  const archetypes = await adminGet<ArchetypeView[]>('/entity-types/archetypes');
  return (
    <>
      <h1>Create an entity type</h1>
      <h2>From an archetype</h2>
      <p>
        An archetype copies a template of fields. The transaction archetype references the party and
        item types; create those first or edit the references afterwards.
      </p>
      <EntityTypeCreateForm archetypes={archetypes} />
      <h2>From JSON</h2>
      <JsonEditorForm
        initialValue={STARTER}
        method="POST"
        path="/entity-types"
        submitLabel="Create"
        testId="entity-type-json"
        nextHref="/admin/entity-types/{key}"
      >
        <SchemaOutline schema={jsonSchemaOf('entityType')} title="Entity type schema" />
      </JsonEditorForm>
    </>
  );
}
