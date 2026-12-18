import { jsonSchemaOf } from '@tessera/schemas';
import { notFound } from 'next/navigation';
import { JsonEditorForm } from '@/components/admin/json-editor-form';
import { SchemaOutline } from '@/components/admin/schema-outline';
import { tenantGate } from '@/components/admin/tenant-gate';
import { adminSession } from '@/lib/admin/session';

const STARTERS = {
  dimensions: {
    schema: 'dimension',
    title: 'dimension',
    starter: {
      key: 'example.category',
      name: 'Category',
      entityType: 'example',
      field: 'category',
    },
  },
  metrics: {
    schema: 'metric',
    title: 'metric',
    starter: {
      key: 'total_amount',
      name: 'Total amount',
      entityType: 'example',
      aggregation: 'sum',
      field: 'amount',
      format: { kind: 'money', currency: 'GBP' },
    },
  },
} as const;

/** `PUT /semantic/definitions/:kind/:key` under the document's own key (R1.25). */
export default async function NewDefinitionPage({ params }: { params: Promise<{ kind: string }> }) {
  const { kind } = await params;
  if (kind !== 'dimensions' && kind !== 'metrics') notFound();
  const session = await adminSession();
  const gate = tenantGate(session, ['semantic.manage']);
  if (gate) return gate;
  const entry = STARTERS[kind];
  return (
    <>
      <h1>Create a {entry.title}</h1>
      <p>
        A dimension key is <code>entity_type.field</code>; a metric is an aggregation over a field
        of one entity type, or a formula over other metric keys.
      </p>
      <JsonEditorForm
        initialValue={entry.starter}
        method="PUT"
        path={`/semantic/definitions/${kind}/{key}`}
        submitLabel="Create"
        testId="definition-editor"
        nextHref={`/admin/semantic/${kind}/{key}`}
      >
        <SchemaOutline schema={jsonSchemaOf(entry.schema)} title={`${entry.title} schema`} />
      </JsonEditorForm>
    </>
  );
}
