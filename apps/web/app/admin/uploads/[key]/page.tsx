import { jsonSchemaOf } from '@tessera/schemas';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/admin/action-button';
import styles from '@/components/admin/admin.module.css';
import { SchemaOutline } from '@/components/admin/schema-outline';
import { tenantGate } from '@/components/admin/tenant-gate';
import { UploadForm } from '@/components/admin/upload-form';
import { UploadMappingEditor } from '@/components/admin/upload-mapping-editor';
import { adminGet, adminGetOptional } from '@/lib/admin/api';
import { starterDocument, type MappingTargetField } from '@/lib/admin/mapping-table';
import { adminSession, hasPermission } from '@/lib/admin/session';
import type { EntityTypeView, ParserView, UploadRunView } from '@/lib/admin/types';
import { TitleBar } from '@/components/admin/shell/title-bar';

export default async function UploadPage({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const session = await adminSession();
  const gate = tenantGate(session, ['records.upload', 'sources.manage']);
  if (gate) return gate;
  const path = `/entity-types/${encodeURIComponent(key)}`;
  const type = await adminGetOptional<EntityTypeView>(path);
  if (!type) notFound();
  const canManageSources = hasPermission(session, 'sources.manage');
  const [runs, parserBody] = await Promise.all([
    adminGet<UploadRunView[]>(`${path}/uploads?limit=20`),
    canManageSources ? adminGet<{ parser: ParserView | null }>(`${path}/parser`) : null,
  ]);
  const latestColumns = runs.find((r) => Array.isArray(r.metadata['columns']))?.metadata['columns'];
  const columns = Array.isArray(latestColumns) ? latestColumns.map(String) : [];
  const fields: MappingTargetField[] = type.definition.fields.map((f) => ({
    key: f.key,
    name: f.name,
    type: f.type,
    required: f.required ?? false,
  }));

  return (
    <>
      <TitleBar
        title={`Uploads: ${type.definition.name}`}
        breadcrumb={[
          { label: 'Data' },
          { label: 'Uploads', href: '/admin/uploads' },
          { label: type.definition.name },
        ]}
        actions={
          <>
            <Link href={`/admin/entity-types/${encodeURIComponent(type.key)}`}>
              Edit the entity type
            </Link>
            <Link href={`/admin/records/${encodeURIComponent(type.key)}`}>Records and lineage</Link>
          </>
        }
      />
      {hasPermission(session, 'records.upload') ? <UploadForm entityTypeKey={type.key} /> : null}

      <h2>Runs</h2>
      <div className={styles.tableWrap}>
        <table className={styles.table} data-testid="upload-runs">
          <thead>
            <tr>
              <th>Started</th>
              <th>Trigger</th>
              <th>Status</th>
              <th>File</th>
              <th>Rows</th>
              <th>Written</th>
              <th>Merged</th>
              <th>Rejected</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {runs.map((r) => (
              <tr key={r.id} data-testid="upload-run">
                <td>{r.startedAt.slice(0, 19).replace('T', ' ')}</td>
                <td>{r.trigger}</td>
                <td data-testid="upload-run-status">
                  {r.status}
                  {r.error ? ` (${r.error})` : ''}
                </td>
                <td className={styles.cell}>{String(r.metadata['filename'] ?? '')}</td>
                <td>{r.fetched}</td>
                <td>{r.written}</td>
                <td>{r.merged}</td>
                <td>{r.rejected}</td>
                <td>
                  {canManageSources && r.trigger === 'upload' ? (
                    <ActionButton
                      label="Replay"
                      method="POST"
                      path={`/uploads/${r.id}/replay`}
                      secondary
                      testId="replay-run"
                      successText="Replay queued; the worker parses the rows with the current mapping."
                    />
                  ) : null}
                </td>
              </tr>
            ))}
            {runs.length === 0 ? (
              <tr>
                <td colSpan={9}>No uploads yet.</td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>

      {canManageSources ? (
        <>
          <h2>Mapping</h2>
          <p>
            Maps upload columns to the fields of {type.key}: pick a source column per field and the
            transforms it needs, or edit the document as JSON. Preview runs the mapping over the
            first 50 rows of the latest upload without writing; saving answers with the same
            preview. An upload made before a mapping existed is parsed by Replay.
          </p>
          <UploadMappingEditor
            entityTypeKey={type.key}
            entityTypeFields={fields}
            sampleColumns={columns}
            parser={parserBody?.parser ?? null}
            starter={starterDocument(type.key, fields, columns, {
              decimal: '.',
              dateFormat: 'dd/MM/yyyy',
              timezone: 'Europe/London',
              currency: 'GBP',
            })}
          >
            <SchemaOutline schema={jsonSchemaOf('mappingParser')} title="Mapping schema" />
          </UploadMappingEditor>
        </>
      ) : null}
    </>
  );
}
