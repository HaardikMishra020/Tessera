import { jsonSchemaOf } from '@tessera/schemas';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/admin/action-button';
import { JsonEditorForm } from '@/components/admin/json-editor-form';
import { SchemaOutline } from '@/components/admin/schema-outline';
import { tenantGate } from '@/components/admin/tenant-gate';
import { adminGet } from '@/lib/admin/api';
import { adminSession } from '@/lib/admin/session';
import type { DefinitionView } from '@/lib/admin/types';

export default async function DefinitionPage({
  params,
}: {
  params: Promise<{ kind: string; key: string }>;
}) {
  const { kind, key } = await params;
  if (kind !== 'dimensions' && kind !== 'metrics') notFound();
  const session = await adminSession();
  const gate = tenantGate(session, ['semantic.manage']);
  if (gate) return gate;
  const all = await adminGet<DefinitionView[]>(`/semantic/definitions/${kind}`);
  const definition = all.find((d) => d.key === key);
  if (!definition) notFound();
  const schema = kind === 'dimensions' ? 'dimension' : 'metric';
  const base = `/semantic/definitions/${kind}/${encodeURIComponent(key)}`;
  return (
    <>
      <h1>
        {schema} {definition.key} <small>(version {definition.version})</small>
      </h1>
      <JsonEditorForm
        key={definition.version}
        initialValue={definition.definition}
        method="PUT"
        path={`${base}?version=${definition.version}`}
        testId="definition-editor"
      >
        <SchemaOutline schema={jsonSchemaOf(schema)} title={`${schema} schema`} />
      </JsonEditorForm>
      <h2>Delete</h2>
      <ActionButton
        label={`Delete ${schema}`}
        method="DELETE"
        path={base}
        confirmText={`Delete ${definition.key}? Pages that query it will fail until they are changed.`}
        secondary
        nextHref="/admin/semantic"
      />
    </>
  );
}
