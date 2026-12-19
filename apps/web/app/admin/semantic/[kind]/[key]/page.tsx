import { jsonSchemaOf } from '@tessera/schemas';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/admin/action-button';
import { DimensionEditor } from '@/components/admin/forms/dimension-form';
import { MetricEditor } from '@/components/admin/forms/metric-form';
import { SchemaOutline } from '@/components/admin/schema-outline';
import { tenantGate } from '@/components/admin/tenant-gate';
import { adminGet } from '@/lib/admin/api';
import type { DimensionDoc, MetricDoc } from '@/lib/admin/metric-form';
import { semanticPickers } from '@/lib/admin/semantic-pickers';
import { adminSession } from '@/lib/admin/session';
import type { DefinitionView, SemanticModelView } from '@/lib/admin/types';
import { TitleBar } from '@/components/admin/shell/title-bar';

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
  const [all, model] = await Promise.all([
    adminGet<DefinitionView[]>(`/semantic/definitions/${kind}`),
    adminGet<SemanticModelView>('/semantic/model'),
  ]);
  const definition = all.find((d) => d.key === key);
  if (!definition) notFound();
  const schema = kind === 'dimensions' ? 'dimension' : 'metric';
  const base = `/semantic/definitions/${kind}/${encodeURIComponent(key)}`;
  const pickers = semanticPickers(model);
  const editor = {
    mode: 'edit',
    method: 'PUT',
    path: `${base}?version=${definition.version}`,
    testId: 'definition-editor',
    entityTypes: pickers.entityTypes,
    jsonHelp: <SchemaOutline schema={jsonSchemaOf(schema)} title={`${schema} schema`} />,
  } as const;
  return (
    <>
      <TitleBar
        title={
          <>
            {schema} {definition.key} <small>(version {definition.version})</small>
          </>
        }
        breadcrumb={[
          { label: 'Model' },
          { label: 'Semantic', href: '/admin/semantic' },
          { label: definition.key },
        ]}
      />
      {kind === 'dimensions' ? (
        <DimensionEditor
          key={definition.version}
          {...editor}
          initialValue={definition.definition as DimensionDoc}
        />
      ) : (
        <MetricEditor
          key={definition.version}
          {...editor}
          dimensions={pickers.dimensions}
          metrics={pickers.metrics}
          initialValue={definition.definition as MetricDoc}
        />
      )}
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
