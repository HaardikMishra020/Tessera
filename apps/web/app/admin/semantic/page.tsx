import Link from 'next/link';
import styles from '@/components/admin/admin.module.css';
import { tenantGate } from '@/components/admin/tenant-gate';
import { adminGet } from '@/lib/admin/api';
import { adminSession } from '@/lib/admin/session';
import type { DefinitionView, SemanticModelView } from '@/lib/admin/types';
import { TitleBar } from '@/components/admin/shell/title-bar';

function DefinitionTable({
  kind,
  rows,
}: {
  kind: 'dimensions' | 'metrics';
  rows: DefinitionView[];
}) {
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table} data-testid={`${kind}-list`}>
        <thead>
          <tr>
            <th>Key</th>
            <th>Definition</th>
            <th>Version</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((d) => (
            <tr key={d.key} data-testid={`${kind}-${d.key}`}>
              <td>
                <Link href={`/admin/semantic/${kind}/${encodeURIComponent(d.key)}`}>{d.key}</Link>
              </td>
              <td className={styles.cell}>
                <code>{JSON.stringify(d.definition)}</code>
              </td>
              <td>{d.version}</td>
            </tr>
          ))}
          {rows.length === 0 ? (
            <tr>
              <td colSpan={3}>None yet.</td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}

/** Dimensions and metrics (R1.25) beside the model built from the entity types, so fields are visible. */
export default async function SemanticPage() {
  const session = await adminSession();
  const gate = tenantGate(session, ['semantic.manage']);
  if (gate) return gate;
  const [definitions, model] = await Promise.all([
    adminGet<DefinitionView[]>('/semantic/definitions'),
    adminGet<SemanticModelView>('/semantic/model'),
  ]);
  return (
    <>
      <TitleBar title="Semantic model" breadcrumb={[{ label: 'Model' }, { label: 'Semantic' }]} />
      <h2>Dimensions</h2>
      <p>
        <Link href="/admin/semantic/dimensions/new">Create a dimension</Link>
        {' · '}
        <Link href="/admin/import?kind=dimensions" data-testid="dimensions-import">
          Import JSON
        </Link>
      </p>
      <DefinitionTable kind="dimensions" rows={definitions.filter((d) => d.kind === 'dimension')} />
      <h2>Metrics</h2>
      <p>
        <Link href="/admin/semantic/metrics/new">Create a metric</Link>
        {' · '}
        <Link href="/admin/import?kind=metrics" data-testid="metrics-import">
          Import JSON
        </Link>
      </p>
      <DefinitionTable kind="metrics" rows={definitions.filter((d) => d.kind === 'metric')} />
      <h2>Available fields</h2>
      <div className={styles.tableWrap}>
        <table className={styles.table} data-testid="model-fields">
          <thead>
            <tr>
              <th>Entity type</th>
              <th>Field</th>
              <th>Type</th>
              <th>Dimension key</th>
            </tr>
          </thead>
          <tbody>
            {model.entityTypes.flatMap((t) =>
              t.fields.map((f) => (
                <tr key={`${t.key}.${f.key}`}>
                  <td>{t.key}</td>
                  <td>{f.key}</td>
                  <td>
                    {f.type}
                    {f.referenceTo ? ` → ${f.referenceTo}` : ''}
                  </td>
                  <td>
                    <code>
                      {t.key}.{f.key}
                    </code>
                  </td>
                </tr>
              )),
            )}
          </tbody>
        </table>
      </div>
      {model.relations.length > 0 ? (
        <p className={styles.status}>
          Relations:{' '}
          {model.relations.map((r) => `${r.fromEntity}.${r.field} → ${r.toEntity}`).join('; ')}
        </p>
      ) : null}
    </>
  );
}
