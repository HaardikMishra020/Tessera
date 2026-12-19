import { jsonSchemaOf } from '@tessera/schemas';
import { notFound } from 'next/navigation';
import { DimensionEditor } from '@/components/admin/forms/dimension-form';
import { MetricEditor } from '@/components/admin/forms/metric-form';
import { SchemaOutline } from '@/components/admin/schema-outline';
import { tenantGate } from '@/components/admin/tenant-gate';
import { adminGet } from '@/lib/admin/api';
import { semanticPickers } from '@/lib/admin/semantic-pickers';
import { adminSession } from '@/lib/admin/session';
import type { SemanticModelView } from '@/lib/admin/types';
import { TitleBar } from '@/components/admin/shell/title-bar';

/** `PUT /semantic/definitions/:kind/:key` under the document's own key (R1.25, Spec 09 R9.10). */
export default async function NewDefinitionPage({ params }: { params: Promise<{ kind: string }> }) {
  const { kind } = await params;
  if (kind !== 'dimensions' && kind !== 'metrics') notFound();
  const session = await adminSession();
  const gate = tenantGate(session, ['semantic.manage']);
  if (gate) return gate;
  const pickers = semanticPickers(await adminGet<SemanticModelView>('/semantic/model'));
  const editor = {
    method: 'PUT',
    path: `/semantic/definitions/${kind}/{key}`,
    submitLabel: 'Create',
    testId: 'definition-editor',
    nextHref: `/admin/semantic/${kind}/{key}`,
  } as const;
  return kind === 'dimensions' ? (
    <>
      <TitleBar
        title="Create a dimension"
        breadcrumb={[
          { label: 'Model' },
          { label: 'Semantic', href: '/admin/semantic' },
          { label: 'New dimension' },
        ]}
        description="A dimension groups and filters by one field of an entity type."
      />
      <DimensionEditor
        {...editor}
        mode="create"
        entityTypes={pickers.entityTypes}
        initialValue={{ key: '', name: '', entityType: '', field: '' }}
        jsonHelp={<SchemaOutline schema={jsonSchemaOf('dimension')} title="dimension schema" />}
      />
    </>
  ) : (
    <>
      <TitleBar
        title="Create a metric"
        breadcrumb={[
          { label: 'Model' },
          { label: 'Semantic', href: '/admin/semantic' },
          { label: 'New metric' },
        ]}
        description="A metric is an aggregation over a field of one entity type, or a formula over other metrics."
      />
      <MetricEditor
        {...editor}
        mode="create"
        entityTypes={pickers.entityTypes}
        dimensions={pickers.dimensions}
        metrics={pickers.metrics}
        initialValue={{ key: '', name: '', entityType: '', aggregation: 'count' }}
        jsonHelp={<SchemaOutline schema={jsonSchemaOf('metric')} title="metric schema" />}
      />
    </>
  );
}
