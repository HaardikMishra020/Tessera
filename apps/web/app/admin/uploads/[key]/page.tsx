import { jsonSchemaOf } from '@tessera/schemas';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/admin/action-button';
import styles from '@/components/admin/admin.module.css';
import { MappingEditor } from '@/components/admin/mapping-editor';
import { SchemaOutline } from '@/components/admin/schema-outline';
import { tenantGate } from '@/components/admin/tenant-gate';
import { UploadForm } from '@/components/admin/upload-form';
import { adminGet, adminGetOptional } from '@/lib/admin/api';
import { adminSession, hasPermission } from '@/lib/admin/session';
import type { EntityTypeView, ParserView, UploadRunView } from '@/lib/admin/types';

/**
 * A starting mapping: every field of the type, fed by the upload column with the same name when
 * one exists (case-insensitive), with a date or number transform where the field type calls for it.
 */
function starterMapping(type: EntityTypeView, columns: string[]): unknown {
  const byLower = new Map(columns.map((c) => [c.toLowerCase(), c]));
  return {
    kind: 'mapping',
    entityType: type.key,
    skipRows: 0,
    columns: type.definition.fields.map((f) => {
      const source = byLower.get(f.key.toLowerCase()) ?? byLower.get(f.name.toLowerCase()) ?? null;
      const transforms =
        f.type === 'date' || f.type === 'timestamp'
          ? [{ op: 'parse_date', format: 'dd/MM/yyyy' }]
          : ['money', 'quantity', 'integer', 'decimal'].includes(f.type)
            ? [{ op: 'parse_number', decimal: '.' }]
            : [{ op: 'trim' }];
      return { source, target: f.key, transforms };
    }),
    locale: { decimal: '.', dateFormat: 'dd/MM/yyyy', timezone: 'Europe/London', currency: 'GBP' },
  };
}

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

  return (
    <>
      <h1>Uploads: {type.definition.name}</h1>
      <p>
        <Link href={`/admin/entity-types/${encodeURIComponent(type.key)}`}>
          Edit the entity type
        </Link>
      </p>
      {hasPermission(session, 'records.upload') ? <UploadForm entityTypeKey={type.key} /> : null}

      <h2>Runs</h2>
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

      {canManageSources ? (
        <>
          <h2>Mapping</h2>
          <p>
            Maps upload columns to the fields of {type.key}. Preview runs the mapping over the first
            50 rows of the latest upload without writing; saving answers with the same preview. An
            upload made before a mapping existed is parsed by Replay.
          </p>
          <MappingEditor
            entityTypeKey={type.key}
            parser={parserBody?.parser ?? null}
            starter={starterMapping(type, columns)}
          >
            <SchemaOutline schema={jsonSchemaOf('mappingParser')} title="Mapping schema" />
          </MappingEditor>
        </>
      ) : null}
    </>
  );
}
