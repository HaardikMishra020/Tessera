'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  coerceDocument,
  starterDocument,
  type MappingDocument,
  type MappingTargetField,
} from '@/lib/admin/mapping-table';
import type { MappingPreview, ParserView } from '@/lib/admin/types';
import admin from '../admin.module.css';
import { callJson, type ApiFailure } from '../client-api';
import { SuggestMappingButton } from '../assistant/suggest-mapping-button';
import { MappingEditor } from '../mapping-editor';
import styles from './sources.module.css';

export interface MappingTargetType {
  key: string;
  name: string;
  fields: MappingTargetField[];
}

export interface SourceMappingEditorProps {
  sourceId: string;
  parser: ParserView | null;
  /** The tenant's entity types; the mapping targets one of them. */
  entityTypes: MappingTargetType[];
  /** Whether a run has fetched raw records, so a preview can show sample columns. */
  hasSample: boolean;
  /**
   * The newest run that stored raw records of its own; the preview reads that run. Without it the
   * API previews the latest run, which may hold no raw records when every record was a duplicate.
   */
  sampleRunId: string | null;
  /** Whether the user may ask the assistant for a mapping (`ai.generate`, R6.18). */
  canSuggest?: boolean;
  children?: ReactNode;
}

const STARTER_LOCALE = {
  decimal: '.' as const,
  dateFormat: 'yyyy-MM-dd',
  timezone: 'UTC',
  currency: 'GBP',
};

function sampleOf(preview: MappingPreview | null): {
  columns: string[];
  rows: Record<string, unknown>[];
} {
  if (!preview) return { columns: [], rows: [] };
  const rows = preview.rows.map((r) => r.source);
  return { columns: [...new Set(rows.flatMap((r) => Object.keys(r)))], rows };
}

/**
 * The mapping of a live source (R2.17): wraps the reusable editor around `GET/PUT
 * /sources/:id/parser` and `POST /sources/:id/parser/preview`. A live source has no fixed entity
 * type, so the target is chosen here on first save; sample columns come from the raw records the
 * preview returns for the latest run, loaded once when the section opens.
 */
export function SourceMappingEditor({
  sourceId,
  parser,
  entityTypes,
  hasSample,
  sampleRunId,
  canSuggest = false,
  children,
}: SourceMappingEditorProps) {
  const router = useRouter();
  const existing = useMemo(() => (parser ? coerceDocument(parser.definition, '') : null), [parser]);
  const initialType = existing?.entityType || entityTypes[0]?.key || '';
  const [entityType, setEntityType] = useState(initialType);
  const type = entityTypes.find((t) => t.key === entityType) ?? null;
  const [value, setValue] = useState<MappingDocument>(
    () => existing ?? starterDocument(initialType, type?.fields ?? [], [], STARTER_LOCALE),
  );
  const [touched, setTouched] = useState(existing !== null);
  const [preview, setPreview] = useState<MappingPreview | null>(null);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState<'preview' | 'save' | null>(null);
  // The raw columns and rows of the latest preview; kept when the target type changes, since the
  // sample describes the source, not the type.
  const [sample, setSample] = useState<{ columns: string[]; rows: Record<string, unknown>[] }>({
    columns: [],
    rows: [],
  });
  const base = `/sources/${encodeURIComponent(sourceId)}/parser`;

  const onChange = (next: MappingDocument) => {
    setTouched(true);
    setValue(next);
  };

  const chooseType = (key: string) => {
    const next = entityTypes.find((t) => t.key === key);
    setEntityType(key);
    setTouched(false);
    setValue(starterDocument(key, next?.fields ?? [], sample.columns, STARTER_LOCALE));
    setPreview(null);
  };

  async function run(mode: 'preview' | 'save', quiet = false): Promise<void> {
    setFailure(null);
    setMessage(null);
    setBusy(mode);
    const document = { ...value, entityType };
    if (mode === 'preview') {
      const query = sampleRunId ? `?runId=${encodeURIComponent(sampleRunId)}` : '';
      const result = await callJson<MappingPreview>(`${base}/preview${query}`, 'POST', document);
      setBusy(null);
      if (!result.ok) {
        if (!quiet) setFailure(result);
        return;
      }
      const next = sampleOf(result.body);
      setPreview(result.body);
      setSample(next);
      if (!quiet) setMessage('Preview of the latest run; nothing was written.');
      // The untouched starter can now suggest a source column per field.
      if (!touched && type)
        setValue(starterDocument(entityType, type.fields, next.columns, STARTER_LOCALE));
      return;
    }
    const version = parser ? `?version=${parser.version}` : '';
    const result = await callJson<{ parser: ParserView; preview: MappingPreview }>(
      `${base}${version}`,
      'PUT',
      document,
    );
    setBusy(null);
    if (!result.ok) {
      setFailure(result);
      return;
    }
    setPreview(result.body.preview);
    setMessage(`Saved mapping version ${result.body.parser.version}.`);
    router.refresh();
  }

  // Load the sample columns once per mount: a quiet preview of the document over the latest run.
  const loaded = useRef(false);
  const initialPreview = useRef(() => run('preview', true));
  initialPreview.current = () => run('preview', true);
  useEffect(() => {
    if (loaded.current || !hasSample || !type || type.fields.length === 0) return;
    loaded.current = true;
    void initialPreview.current();
  }, [hasSample, type]);

  return (
    <div style={{ display: 'grid', gap: '1rem' }}>
      <label className={styles.field} style={{ maxWidth: '24rem' }}>
        Target entity type
        <select
          value={entityType}
          onChange={(e) => chooseType(e.target.value)}
          disabled={parser !== null}
          data-testid="source-mapping-entity-type"
        >
          {entityTypes.map((t) => (
            <option key={t.key} value={t.key}>
              {t.name} ({t.key})
            </option>
          ))}
          {entityTypes.length === 0 ? <option value="">No entity types yet</option> : null}
        </select>
        {parser ? (
          <span className={styles.hint}>
            The saved mapping targets {entityType}; create another source to feed a second type.
          </span>
        ) : null}
      </label>
      {!hasSample ? (
        <p className={styles.muted}>
          No run has fetched records yet; press Run now above, then Preview to see the columns.
        </p>
      ) : null}
      {canSuggest && parser === null && hasSample && entityType ? (
        <SuggestMappingButton sourceId={sourceId} entityType={entityType} />
      ) : null}
      <MappingEditor
        entityTypeFields={type?.fields ?? []}
        sampleColumns={sample.columns}
        sampleRows={sample.rows}
        value={value}
        onChange={onChange}
        onPreview={() => void run('preview')}
        onSave={() => void run('save')}
        preview={preview}
        status={{
          busy,
          message,
          failure,
          versionLabel: parser ? `version ${parser.version}` : 'not saved yet',
        }}
      >
        {children}
      </MappingEditor>
      {parser === null && entityTypes.length === 0 ? (
        <p className={`${admin.status} ${styles.error}`}>
          Create an entity type before mapping this source.
        </p>
      ) : null}
    </div>
  );
}
