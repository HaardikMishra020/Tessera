import { jsonSchemaOf } from '@tessera/schemas';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/admin/action-button';
import styles from '@/components/admin/admin.module.css';
import { SchemaOutline } from '@/components/admin/schema-outline';
import { AiParserEditor } from '@/components/admin/sources/ai-parser-editor';
import { FileDrop } from '@/components/admin/sources/file-drop';
import { HealthBadge } from '@/components/admin/sources/health-badge';
import { SourceMappingEditor } from '@/components/admin/sources/source-mapping-editor';
import { SourceRuns } from '@/components/admin/sources/source-runs';
import { SourceScheduleForm } from '@/components/admin/sources/source-schedule-form';
import { SourceSettings } from '@/components/admin/sources/source-settings';
import sources from '@/components/admin/sources/sources.module.css';
import { tenantGate } from '@/components/admin/tenant-gate';
import { adminGet, adminGetOptional } from '@/lib/admin/api';
import type { SourceDocumentView } from '@/lib/admin/ai-parser';
import type { ReviewCounts } from '@/lib/admin/review';
import { adminSession, hasPermission } from '@/lib/admin/session';
import {
  formatTime,
  scheduleSummary,
  UPLOAD_CONNECTOR,
  type ConnectorRunView,
  type ConnectorView,
  type DataSourceView,
} from '@/lib/admin/sources';
import type { EntityTypeView, ParserView } from '@/lib/admin/types';
import { TitleBar } from '@/components/admin/shell/title-bar';

const SECTIONS = [
  { id: 'overview', label: 'Overview' },
  { id: 'schedule', label: 'Schedule' },
  { id: 'runs', label: 'Runs' },
  { id: 'mapping', label: 'Mapping' },
  { id: 'danger', label: 'Danger zone' },
];

/** A source that receives files has no schedule; its parser is an AI extraction parser (R3.23). */
const FILE_SECTIONS = [
  { id: 'overview', label: 'Overview' },
  { id: 'files', label: 'Files' },
  { id: 'runs', label: 'Runs' },
  { id: 'parser', label: 'Parser' },
  { id: 'danger', label: 'Danger zone' },
];

/**
 * One source (R2.16): configuration, schedule, run history, mapping and deletion. A source whose
 * connector receives files (Spec 03, R3.23) shows a file drop and an AI parser section instead of
 * the schedule and the mapping, and links to its pending review items (R3.24).
 */
export default async function SourcePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await adminSession();
  const gate = tenantGate(session, ['sources.manage']);
  if (gate) return gate;
  const path = `/sources/${encodeURIComponent(id)}`;
  const source = await adminGetOptional<DataSourceView>(path);
  if (!source) notFound();

  if (source.connector === UPLOAD_CONNECTOR) {
    return (
      <>
        <TitleBar
          title={source.name}
          breadcrumb={[
            { label: 'Data' },
            { label: 'Sources', href: '/admin/sources' },
            { label: source.name },
          ]}
          description={
            <>
              This is a file upload source; its files, runs and mapping are managed from{' '}
              <Link href="/admin/uploads">Uploads</Link>.
            </>
          }
        />
      </>
    );
  }

  const [connectors, runs, parserBody, types] = await Promise.all([
    adminGet<ConnectorView[]>('/connectors'),
    adminGet<ConnectorRunView[]>(`${path}/runs?limit=50`),
    adminGet<{ parser: ParserView | null }>(`${path}/parser`),
    adminGet<EntityTypeView[]>('/entity-types'),
  ]);
  const connector = connectors.find((c) => c.key === source.connector) ?? null;
  const parser = parserBody.parser;
  const fileLimits = connector?.files ?? null;
  // An AI parser keeps its editor even if its connector is no longer loaded.
  const aiParser = fileLimits !== null || parser?.kind === 'ai';
  const canReview = hasPermission(session, 'records.review');
  const [documents, reviewCounts] = await Promise.all([
    fileLimits ? adminGet<SourceDocumentView[]>(`${path}/documents`) : Promise.resolve([]),
    canReview ? adminGet<ReviewCounts>('/review-items/counts') : Promise.resolve(null),
  ]);
  const pending = reviewCounts
    ? reviewCounts.counts
        .filter((c) => c.sourceId === source.id)
        .reduce((sum, c) => sum + c.pending, 0)
    : null;
  // Raw records are deduplicated by content, so a later run may fetch rows yet store none of its
  // own: the preview reads the newest run that did store some.
  const sampleRun =
    runs.find(
      (r) =>
        r.trigger !== 'replay' &&
        r.status === 'succeeded' &&
        (typeof r.metadata['newRawRecords'] === 'number'
          ? r.metadata['newRawRecords'] > 0
          : r.fetched > 0),
    ) ?? null;
  const hasSample = sampleRun !== null;
  const entityTypes = types
    .filter((t) => t.status === 'active')
    .map((t) => ({
      key: t.key,
      name: t.definition.name,
      fields: t.definition.fields.map((f) => ({
        key: f.key,
        name: f.name,
        type: f.type,
        required: f.required ?? false,
      })),
    }));

  return (
    <>
      <TitleBar
        title={source.name}
        titleTestId="source-title"
        breadcrumb={[
          { label: 'Data' },
          { label: 'Sources', href: '/admin/sources' },
          { label: source.name },
        ]}
      />
      <div className={sources.headerMeta} data-testid="source-header">
        <span>{connector?.name ?? source.connector}</span>
        <span>Stream {source.stream}</span>
        <span data-testid="source-schedule-summary">{scheduleSummary(source.schedule)}</span>
        <span>Last run {formatTime(source.lastRunAt)}</span>
        <HealthBadge health={source.health} testId="source-health" />
        <span>{source.status}</span>
        {pending !== null ? (
          <Link
            href={`/admin/review?sourceId=${encodeURIComponent(source.id)}`}
            data-testid="source-pending-review"
          >
            {pending === 1 ? '1 item' : `${pending} items`} waiting for review
          </Link>
        ) : null}
      </div>
      <nav className={sources.sectionNav} aria-label="Source sections">
        {(aiParser ? FILE_SECTIONS : SECTIONS).map((s) => (
          <a key={s.id} href={`#${s.id}`}>
            {s.label}
          </a>
        ))}
      </nav>

      <section id="overview" className={sources.section}>
        <h2 style={{ marginTop: 0 }}>Overview</h2>
        {connector ? (
          <SourceSettings source={source} connector={connector} />
        ) : (
          <p className={styles.alert} role="alert">
            The connector {source.connector} is not loaded on the API, so the configuration cannot
            be edited. Add its module to TESSERA_MODULES.
          </p>
        )}
      </section>

      {aiParser ? null : (
        <section id="schedule" className={sources.section}>
          <h2>Schedule</h2>
          <SourceScheduleForm sourceId={source.id} schedule={source.schedule} />
        </section>
      )}

      {fileLimits ? (
        <section id="files" className={sources.section}>
          <h2>Files</h2>
          <p>
            Each distinct file becomes one document for the parser to read; a file the source
            already holds is skipped. An upload starts a run.
          </p>
          <FileDrop sourceId={source.id} limits={fileLimits} />
        </section>
      ) : null}

      <section id="runs" className={sources.section}>
        <h2>Runs</h2>
        <SourceRuns
          sourceId={source.id}
          initialRuns={runs}
          hasParser={parser !== null}
          canRun={fileLimits === null}
        />
      </section>

      {aiParser ? (
        <section id="parser" className={sources.section}>
          <h2>Parser</h2>
          <p>
            An AI model reads each document and proposes records of the target entity type, each
            with a confidence and the text it read. Candidates at or above the threshold are
            written; the rest wait in the{' '}
            <Link href={`/admin/review?sourceId=${encodeURIComponent(source.id)}`}>
              review queue
            </Link>
            . Preview reads one document without writing.
          </p>
          <AiParserEditor
            sourceId={source.id}
            parser={parser}
            entityTypes={entityTypes}
            documents={documents}
          />
        </section>
      ) : (
        <section id="mapping" className={sources.section}>
          <h2>Mapping</h2>
          <p>
            Maps the fetched records&apos; fields to an entity type: pick a source column per field
            and the transforms it needs, or edit the document as JSON. Preview runs the mapping over
            the first 50 records of the latest run without writing; a run fetched before the mapping
            existed is parsed by Replay.
          </p>
          <SourceMappingEditor
            sourceId={source.id}
            parser={parser}
            entityTypes={entityTypes}
            hasSample={hasSample}
            sampleRunId={sampleRun?.id ?? null}
            canSuggest={hasPermission(session, 'ai.generate')}
          >
            <SchemaOutline schema={jsonSchemaOf('mappingParser')} title="Mapping schema" />
          </SourceMappingEditor>
        </section>
      )}

      <section id="danger" className={sources.section}>
        <h2>Danger zone</h2>
        <div className={sources.danger}>
          <p>
            Deleting the source removes its runs and raw records. Typed records already written
            stay, with their lineage pointing at a source that no longer exists.
          </p>
          <ActionButton
            label="Delete source"
            method="DELETE"
            path={path}
            confirmText={`Delete ${source.name} and its run history? This cannot be undone.`}
            secondary
            testId="source-delete"
            nextHref="/admin/sources"
            successText="Deleted."
          />
        </div>
      </section>
    </>
  );
}
