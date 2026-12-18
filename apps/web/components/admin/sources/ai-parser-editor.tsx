'use client';

import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import {
  definitionOf,
  draftOf,
  parseThreshold,
  type AiParserDraft,
  type AiPreview,
  type SourceDocumentView,
} from '@/lib/admin/ai-parser';
import {
  confidenceLevel,
  displayValue,
  formatConfidence,
  reviewFields,
  type ReviewField,
} from '@/lib/admin/review';
import type { ParserView } from '@/lib/admin/types';
import admin from '../admin.module.css';
import { ApiErrorNotice } from '../api-error';
import { callJson, type ApiFailure } from '../client-api';
import review from '../review/review.module.css';
import styles from './sources.module.css';

export interface AiTargetType {
  key: string;
  name: string;
  fields: ReviewField[];
}

export interface AiParserEditorProps {
  sourceId: string;
  parser: ParserView | null;
  entityTypes: AiTargetType[];
  /** The source's documents, newest first; the preview runs on the chosen one. */
  documents: SourceDocumentView[];
}

const LEVEL_CLASS = { high: review.high, medium: review.medium, low: review.low } as const;

/**
 * The parser section of a file source (Spec 03, R3.13, R3.17, R3.23): the target entity type, the
 * administrator's instruction, a description and example per field, and the confidence threshold.
 * Preview runs the parser on a chosen document without writing and shows each candidate with its
 * confidence, evidence and whether it would be written or sent to the review queue; Save stores a
 * new parser version. A saved parser keeps its target type.
 */
export function AiParserEditor({ sourceId, parser, entityTypes, documents }: AiParserEditorProps) {
  const router = useRouter();
  const [draft, setDraft] = useState<AiParserDraft>(() =>
    draftOf(parser?.definition ?? null, entityTypes[0]?.key ?? ''),
  );
  const [chosenDocument, setDocumentId] = useState('');
  // Until one is chosen, the newest document (the list grows after an upload refreshes the page).
  const documentId = documents.some((d) => d.rawRecordId === chosenDocument)
    ? chosenDocument
    : (documents[0]?.rawRecordId ?? '');
  const [preview, setPreview] = useState<AiPreview | null>(null);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState<'preview' | 'save' | null>(null);
  const type = entityTypes.find((t) => t.key === draft.entityType) ?? null;
  const fields = useMemo(() => reviewFields(type?.fields ?? []), [type]);
  const base = `/sources/${encodeURIComponent(sourceId)}/parser`;
  const thresholdInvalid = parseThreshold(draft.threshold) === null;

  const update = (patch: Partial<AiParserDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const setHint = (key: string, part: 'description' | 'example', value: string) =>
    setDraft((d) => ({
      ...d,
      hints: {
        ...d.hints,
        [key]: { description: '', example: '', ...d.hints[key], [part]: value },
      },
    }));

  async function run(mode: 'preview' | 'save'): Promise<void> {
    setFailure(null);
    setMessage(null);
    setBusy(mode);
    const definition = definitionOf(
      draft,
      fields.map((f) => f.key),
    );
    if (mode === 'preview') {
      const result = await callJson<AiPreview>(`${base}/preview`, 'POST', {
        ...definition,
        ...(documentId ? { rawRecordId: documentId } : {}),
      });
      setBusy(null);
      if (!result.ok) {
        setFailure(result);
        return;
      }
      setPreview(result.body);
      setMessage(`Preview of ${result.body.fileName ?? 'the document'}; nothing was written.`);
      return;
    }
    const version = parser ? `?version=${parser.version}` : '';
    const result = await callJson<{ parser: ParserView }>(`${base}${version}`, 'PUT', definition);
    setBusy(null);
    if (!result.ok) {
      setFailure(result);
      return;
    }
    setMessage(`Saved AI parser version ${result.body.parser.version}.`);
    router.refresh();
  }

  return (
    <div style={{ display: 'grid', gap: '1rem' }} data-testid="ai-parser-editor">
      <div className={styles.configForm}>
        <label className={styles.field}>
          Target entity type
          <select
            value={draft.entityType}
            onChange={(e) => {
              update({ entityType: e.target.value });
              setPreview(null);
            }}
            disabled={parser !== null}
            data-testid="ai-parser-entity-type"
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
              The saved parser targets {draft.entityType}; create another source to feed a second
              type.
            </span>
          ) : null}
        </label>
        <label className={styles.field}>
          Instruction (required)
          <textarea
            value={draft.instruction}
            onChange={(e) => update({ instruction: e.target.value })}
            rows={4}
            placeholder="What the documents are and which part of them is one record."
            data-testid="ai-parser-instruction"
          />
          <span className={styles.hint}>
            Sent to the model with each document. Name what one record is and what to ignore.
          </span>
        </label>
        <label className={styles.field} style={{ maxWidth: '14rem' }}>
          Confidence threshold (0 to 1)
          <input
            type="number"
            min={0}
            max={1}
            step={0.05}
            value={draft.threshold}
            onChange={(e) => update({ threshold: e.target.value })}
            aria-invalid={thresholdInvalid}
            aria-describedby="ai-threshold-hint"
            data-testid="ai-parser-threshold"
          />
          <span id="ai-threshold-hint" className={thresholdInvalid ? styles.error : styles.hint}>
            {thresholdInvalid
              ? 'Enter a number between 0 and 1.'
              : 'Candidates below it wait in the review queue instead of being written.'}
          </span>
        </label>
      </div>

      <fieldset className={styles.fieldset}>
        <legend>Field hints (optional)</legend>
        {fields.length === 0 ? (
          <p className={styles.muted}>Choose an entity type with fields first.</p>
        ) : (
          <table className={admin.table} data-testid="ai-parser-hints">
            <thead>
              <tr>
                <th scope="col">Field</th>
                <th scope="col">Description</th>
                <th scope="col">Example</th>
              </tr>
            </thead>
            <tbody>
              {fields.map((f) => (
                <tr key={f.key}>
                  <th scope="row" style={{ fontWeight: 500 }}>
                    {f.name}{' '}
                    <span className={styles.hint}>
                      {f.key}, {f.type}
                      {f.required ? ', required' : ''}
                    </span>
                  </th>
                  <td>
                    <input
                      className={review.textarea}
                      style={{ minHeight: 0 }}
                      value={draft.hints[f.key]?.description ?? ''}
                      onChange={(e) => setHint(f.key, 'description', e.target.value)}
                      aria-label={`Description of ${f.name}`}
                      data-testid={`ai-hint-description-${f.key}`}
                    />
                  </td>
                  <td>
                    <input
                      className={review.textarea}
                      style={{ minHeight: 0 }}
                      value={draft.hints[f.key]?.example ?? ''}
                      onChange={(e) => setHint(f.key, 'example', e.target.value)}
                      aria-label={`Example of ${f.name}`}
                      data-testid={`ai-hint-example-${f.key}`}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </fieldset>

      <div className={admin.actions}>
        <label className={styles.field} style={{ minWidth: '18rem' }}>
          Preview on document
          <select
            value={documentId}
            onChange={(e) => setDocumentId(e.target.value)}
            disabled={documents.length === 0}
            data-testid="ai-parser-document"
          >
            {documents.map((d) => (
              <option key={d.rawRecordId} value={d.rawRecordId}>
                {d.fileName ?? d.rawRecordId}
                {d.pageCount !== null
                  ? ` (${d.pageCount} ${d.pageCount === 1 ? 'page' : 'pages'})`
                  : ''}
              </option>
            ))}
            {documents.length === 0 ? <option value="">Upload a document first</option> : null}
          </select>
        </label>
        <button
          type="button"
          className={`${admin.button} ${admin.secondary}`}
          onClick={() => void run('preview')}
          disabled={busy !== null || documents.length === 0 || !type}
          data-testid="ai-parser-preview"
        >
          {busy === 'preview' ? 'Reading the document…' : 'Preview'}
        </button>
        <button
          type="button"
          className={admin.button}
          onClick={() => void run('save')}
          disabled={busy !== null || !type}
          data-testid="ai-parser-save"
        >
          {busy === 'save' ? 'Saving…' : 'Save parser'}
        </button>
        <span className={styles.muted}>
          {parser ? `version ${parser.version}` : 'not saved yet'}
        </span>
      </div>
      {message ? (
        <p role="status" className={admin.status} data-testid="ai-parser-status">
          {message}
        </p>
      ) : null}
      {failure ? <ApiErrorNotice message={failure.message} issues={failure.issues} /> : null}
      {preview ? <AiPreviewTable preview={preview} fields={fields} /> : null}
    </div>
  );
}

function AiPreviewTable({ preview, fields }: { preview: AiPreview; fields: ReviewField[] }) {
  const nameOf = (key: string) => fields.find((f) => f.key === key)?.name ?? key;
  return (
    <div style={{ display: 'grid', gap: '0.5rem' }} data-testid="ai-preview">
      <p className={admin.status} data-testid="ai-preview-summary">
        {preview.summary.candidates} {preview.summary.candidates === 1 ? 'candidate' : 'candidates'}
        : {preview.summary.wouldWrite} would be written, {preview.summary.wouldQueue} would go to
        the review queue. Read by {preview.provider} ({preview.model}).
        {preview.unreadablePages.length > 0
          ? ` Pages the provider could not read: ${preview.unreadablePages.join(', ')}.`
          : ''}
      </p>
      <div className={styles.wrap}>
        <table className={admin.table}>
          <thead>
            <tr>
              <th>#</th>
              <th>Outcome</th>
              <th>Confidence</th>
              <th>Values</th>
              <th>Evidence</th>
              <th>Problems</th>
            </tr>
          </thead>
          <tbody>
            {preview.candidates.map((c) => (
              <tr key={c.index} data-testid={`ai-candidate-${c.index}`} data-outcome={c.status}>
                <td>{c.index + 1}</td>
                <td>
                  <span
                    className={`${review.pill} ${c.status === 'write' ? review.high : review.medium}`}
                  >
                    {c.status === 'write' ? 'Write' : 'Review'}
                  </span>
                </td>
                <td>
                  <span className={`${review.pill} ${LEVEL_CLASS[confidenceLevel(c.confidence)]}`}>
                    {formatConfidence(c.confidence)}
                  </span>
                </td>
                <td>
                  <dl className={review.values}>
                    {Object.entries(c.values).map(([k, v]) => (
                      <div key={k} style={{ display: 'contents' }}>
                        <dt>{nameOf(k)}</dt>
                        <dd>{displayValue(v)}</dd>
                      </div>
                    ))}
                  </dl>
                </td>
                <td>
                  <dl className={review.values}>
                    {c.evidence.map((e, i) => (
                      <div key={`${e.field}-${i}`} style={{ display: 'contents' }}>
                        <dt>
                          {nameOf(e.field)}, p. {e.page}
                        </dt>
                        <dd>
                          <span className={review.quote}>{e.text}</span>
                        </dd>
                      </div>
                    ))}
                  </dl>
                </td>
                <td className={styles.cell}>
                  {c.reasonText ? <div>{c.reasonText}</div> : null}
                  {c.errors.map((e, i) => (
                    <div key={i} className={styles.error}>
                      {e.field ? `${nameOf(e.field)}: ` : ''}
                      {e.message}
                    </div>
                  ))}
                </td>
              </tr>
            ))}
            {preview.candidates.length === 0 ? (
              <tr>
                <td colSpan={6}>The model found no records in this document.</td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}
