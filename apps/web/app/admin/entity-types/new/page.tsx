import { jsonSchemaOf } from '@tessera/schemas';
import { EntityTypeEditor } from '@/components/admin/forms/entity-type-form';
import { SchemaOutline } from '@/components/admin/schema-outline';
import { tenantGate } from '@/components/admin/tenant-gate';
import { adminGet } from '@/lib/admin/api';
import { EMPTY_ENTITY_TYPE, type ArchetypeTemplate } from '@/lib/admin/entity-type-form';
import { adminSession } from '@/lib/admin/session';
import type { EntityTypeView } from '@/lib/admin/types';

/** `POST /entity-types` with a document built in the form or written as JSON (Spec 09, R9.7). */
export default async function NewEntityTypePage() {
  const session = await adminSession();
  const gate = tenantGate(session, ['entity_types.manage']);
  if (gate) return gate;
  const [archetypes, entityTypes] = await Promise.all([
    adminGet<ArchetypeTemplate[]>('/entity-types/archetypes'),
    adminGet<EntityTypeView[]>('/entity-types'),
  ]);
  return (
    <>
      <h1>Create an entity type</h1>
      <p>
        Start from an archetype or from scratch. The transaction archetype references the party and
        item types; create those first or change the references.
      </p>
      <EntityTypeEditor
        mode="create"
        archetypes={archetypes}
        entityTypes={entityTypes.map((t) => ({ key: t.key, name: t.definition.name }))}
        initialValue={EMPTY_ENTITY_TYPE}
        method="POST"
        path="/entity-types"
        submitLabel="Create"
        testId="entity-type-json"
        nextHref="/admin/entity-types/{key}"
        jsonHelp={<SchemaOutline schema={jsonSchemaOf('entityType')} title="Entity type schema" />}
      />
    </>
  );
}
