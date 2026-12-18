'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import {
  changedFields,
  documentHref,
  evidenceByField,
  fieldErrors,
  fieldHint,
  formStateOf,
  inputTypeOf,
  isCorrected,
  nextPendingId,
  reviewFields,
  valuesOf,
  type FieldErrors,
  type FieldInput,
  type ReviewApproval,
  type ReviewField,
  type ReviewFormState,
  type ReviewItemDetail,
  type ReviewItemView,
} from '@/lib/admin/review';
import { formatTime } from '@/lib/admin/sources';
import admin from '../admin.module.css';
import { ApiErrorNotice } from '../api-error';
import { callJson, type ApiFailure } from '../client-api';
import sources from '../sources/sources.module.css';
import { ConfidencePill } from './confidence-pill';
import styles from './review.module.css';

export interface ReviewItemPanelProps {
  item: ReviewItemDetail;
  /** Pending item ids of the list the reviewer came from, in list order. */
  pendingIds: string[];
  /** The list's filters as a query string (`?sourceId=…`), kept while moving between items. */
  listQuery: string;
}

/** Most page buttons offered beside the document; longer documents list the cited pages only. */
const MAX_PAGE_BUTTONS = 30;

type Decision = 'approved' | 'approved-corrected' | 'rejected';

function withDecision(listQuery: string, decision: Decision): string {
  const q = new URLSearchParams(listQuery.replace(/^\?/, ''));
  q.set('decided', decision);
  return `?${q.toString()}`;
}

/**
 * One review item beside its document (Spec 03, R3.20, R3.21): the PDF opened at the page the
 * evidence cites, and a correction form built from the entity type's fields with the quoted
 * evidence and any validation error under each field. Approve sends the values only when the
 * reviewer changed something (the record is then written with confidence 1); a 400 keeps the item
 * pending and shows the errors beside the fields. After a decision the next pending item opens.
 */
export function ReviewItemPanel({ item, pendingIds, listQuery }: ReviewItemPanelProps) {
  const router = useRouter();
  const fields = useMemo(() => reviewFields(item.fields), [item.fields]);
  const [form, setForm] = useState<ReviewFormState>(() => formStateOf(fields, item.values));
  const [page, setPage] = useState<number | null>(item.page);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [errors, setErrors] = useState<FieldErrors>(() => fieldErrors(fields, item.errors));
  const evidence = useMemo(() => evidenceByField(item.evidence), [item.evidence]);
  const pending = item.status === 'pending';

  const values = valuesOf(fields, form, item.values);
  const corrected = isCorrected(item.values, values);
  const changed = new Set(changedFields(fields, item.values, values));

  const setInput = (key: string, patch: Partial<FieldInput>) =>
    setForm((f) => ({ ...f, [key]: { main: '', unit: '', ...f[key], ...patch } }));

  function moveOn(decision: Decision): void {
    const next = nextPendingId(pendingIds, item.id);
    const query = withDecision(listQuery, decision);
    router.push(
      next ? `/admin/review/${encodeURIComponent(next)}${query}` : `/admin/review${query}`,
    );
    router.refresh();
  }

  async function approve(): Promise<void> {
    setBusy('approve');
    setFailure(null);
    const result = await callJson<ReviewApproval>(
      `/review-items/${encodeURIComponent(item.id)}/approve`,
      'POST',
      corrected ? { values } : {},
    );
    setBusy(null);
    if (!result.ok) {
      setFailure(result);
      if (result.status === 400) setErrors(fieldErrors(fields, result.issues));
      if (result.status === 409) router.refresh();
      return;
    }
    moveOn(result.body.record.corrected ? 'approved-corrected' : 'approved');
  }

  async function reject(): Promise<void> {
    setBusy('reject');
    setFailure(null);
    const trimmed = reason.trim();
    const result = await callJson<ReviewItemView>(
      `/review-items/${encodeURIComponent(item.id)}/reject`,
      'POST',
      trimmed ? { reason: trimmed } : {},
    );
    setBusy(null);
    if (!result.ok) {
      setFailure(result);
      if (result.status === 409) router.refresh();
      return;
    }
    moveOn('rejected');
  }

  const href = documentHref(item, page);
  const download = documentHref(item, null);
  const citedPages = [...new Set(item.evidence.map((e) => e.page))].sort((a, b) => a - b);
  const pageCount = item.document.pageCount ?? 0;
  const pageButtons =
    pageCount > 0 && pageCount <= MAX_PAGE_BUTTONS
      ? Array.from({ length: pageCount }, (_, i) => i + 1)
      : citedPages;

  return (
    <div className={styles.split}>
      <section className={styles.viewer} aria-label="Document">
        <div className={styles.pages}>
          <strong>{item.document.fileName ?? 'Document'}</strong>
          {pageButtons.length > 0 ? <span>Page:</span> : null}
          {pageButtons.map((p) => (
            <button
              key={p}
              type="button"
              className={styles.pageButton}
              aria-pressed={p === page}
              aria-label={`Show page ${p}${citedPages.includes(p) ? ' (cited)' : ''}`}
              onClick={() => setPage(p)}
              data-testid={`review-page-${p}`}
            >
              {p}
              {citedPages.includes(p) ? '*' : ''}
            </button>
          ))}
        </div>
        {href ? (
          <>
            <object
              key={href}
              data={href}
              type={item.document.contentType ?? 'application/pdf'}
              aria-label={`${item.document.fileName ?? 'Document'}, page ${page ?? 1}`}
              data-testid="review-document"
            >
              <p>
                This browser cannot show the document here.{' '}
                <a href={download ?? href} download>
                  Download it
                </a>{' '}
                and open page {page ?? 1}.
              </p>
            </object>
            <p className={sources.hint}>
              Pages marked * hold evidence.{' '}
              <a href={href} target="_blank" rel="noreferrer">
                Open in a new tab
              </a>{' '}
              or{' '}
              <a href={download ?? href} download data-testid="review-document-download">
                download
              </a>
              .
            </p>
          </>
        ) : (
          <p className={sources.muted}>The document file is not available.</p>
        )}
      </section>

      <section className={styles.form} aria-label="Extracted values">
        <div className={styles.reason} data-testid="review-reason">
          <strong>Why it is here:</strong> {item.reasonText}
        </div>
        <div className={admin.actions}>
          <span>
            Confidence <ConfidencePill confidence={item.confidence} testId="review-confidence" />
          </span>
          <span className={sources.muted}>
            {item.source.name} · {item.entityType.name} · candidate {item.candidateIndex + 1} ·
            parser version {item.parser.version}
          </span>
        </div>
        {!pending ? (
          <p role="status" className={styles.notice} data-testid="review-decision">
            {item.status === 'approved' ? 'Approved' : 'Rejected'}
            {item.decidedBy?.email ? ` by ${item.decidedBy.email}` : ''}
            {item.decidedAt ? ` at ${formatTime(item.decidedAt)}` : ''}
            {item.decisionReason ? `: ${item.decisionReason}` : '.'}
          </p>
        ) : null}
        {errors.general.length > 0 ? (
          <div role="alert" className={admin.alert} data-testid="review-general-errors">
            <ul>
              {errors.general.map((m, i) => (
                <li key={i}>{m}</li>
              ))}
            </ul>
          </div>
        ) : null}

        <fieldset disabled={!pending || busy !== null} style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className={sources.hint}>
            Values as extracted. Edit any that are wrong; changed fields are marked.
          </legend>
          <div className={styles.form}>
            {fields.map((f) => (
              <FieldRow
                key={f.key}
                field={f}
                input={form[f.key] ?? { main: '', unit: '' }}
                onChange={(patch) => setInput(f.key, patch)}
                evidence={evidence[f.key] ?? []}
                errors={errors.byField[f.key] ?? []}
                changed={changed.has(f.key)}
                onShowPage={setPage}
              />
            ))}
          </div>
        </fieldset>

        {failure ? <ApiErrorNotice message={failure.message} issues={failure.issues} /> : null}

        {pending ? (
          <>
            <div className={admin.actions}>
              <button
                type="button"
                className={admin.button}
                onClick={() => void approve()}
                disabled={busy !== null}
                data-testid="review-approve"
              >
                {busy === 'approve'
                  ? 'Approving…'
                  : corrected
                    ? 'Approve with corrections'
                    : 'Approve as extracted'}
              </button>
              {corrected ? (
                <button
                  type="button"
                  className={`${admin.button} ${admin.secondary}`}
                  onClick={() => {
                    setForm(formStateOf(fields, item.values));
                    setErrors(fieldErrors(fields, item.errors));
                  }}
                  disabled={busy !== null}
                  data-testid="review-reset"
                >
                  Undo corrections
                </button>
              ) : null}
            </div>
            <p className={sources.hint}>
              {corrected
                ? 'Corrected values are written with confidence 1.'
                : `Approving as extracted keeps the confidence of ${Math.round(item.confidence * 100)}%.`}
            </p>
            <div style={{ display: 'grid', gap: '0.4rem' }}>
              <label className={sources.field} htmlFor="review-reject-reason">
                Reason for rejecting (optional)
              </label>
              <textarea
                id="review-reject-reason"
                className={styles.textarea}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                maxLength={1000}
                disabled={busy !== null}
                data-testid="review-reject-reason"
              />
              <div className={admin.actions}>
                <button
                  type="button"
                  className={`${admin.button} ${admin.secondary}`}
                  onClick={() => void reject()}
                  disabled={busy !== null}
                  data-testid="review-reject"
                >
                  {busy === 'reject' ? 'Rejecting…' : 'Reject'}
                </button>
              </div>
            </div>
          </>
        ) : null}
        <p>
          <Link href={`/admin/review${listQuery}`}>Back to the review queue</Link>
        </p>
      </section>
    </div>
  );
}

interface FieldRowProps {
  field: ReviewField;
  input: FieldInput;
  onChange: (patch: Partial<FieldInput>) => void;
  evidence: { page: number; text: string }[];
  errors: string[];
  changed: boolean;
  onShowPage: (page: number) => void;
}

function FieldRow({
  field,
  input,
  onChange,
  evidence,
  errors,
  changed,
  onShowPage,
}: FieldRowProps) {
  const id = `review-field-${field.key}`;
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [errors.length > 0 ? errorId : null, hintId].filter(Boolean).join(' ');
  const invalid = errors.length > 0;
  const common = {
    id,
    'aria-invalid': invalid,
    'aria-describedby': describedBy,
  } as const;
  const options = field.type === 'category' ? (field.options?.values ?? []) : [];

  let control;
  switch (field.type) {
    case 'money':
    case 'quantity': {
      const money = field.type === 'money';
      control = (
        <div className={styles.inputs}>
          <input
            {...common}
            inputMode="decimal"
            value={input.main}
            onChange={(e) => onChange({ main: e.target.value })}
            data-testid={`review-input-${field.key}`}
          />
          <input
            className={styles.unit}
            aria-label={`${field.name} ${money ? 'currency' : 'unit'}`}
            value={input.unit}
            placeholder={money ? (field.currency ?? 'GBP') : (field.unit ?? 'unit')}
            maxLength={money ? 3 : 32}
            onChange={(e) => onChange({ unit: e.target.value })}
            data-testid={`review-input-${field.key}-unit`}
          />
        </div>
      );
      break;
    }
    case 'boolean':
      control = (
        <div className={styles.inputs}>
          <select
            {...common}
            value={input.main}
            onChange={(e) => onChange({ main: e.target.value })}
            data-testid={`review-input-${field.key}`}
          >
            <option value="">Not stated</option>
            <option value="true">Yes</option>
            <option value="false">No</option>
            {input.main !== '' && input.main !== 'true' && input.main !== 'false' ? (
              <option value={input.main}>{input.main}</option>
            ) : null}
          </select>
        </div>
      );
      break;
    default:
      control = (
        <div className={styles.inputs}>
          <input
            {...common}
            type={inputTypeOf(field, input)}
            inputMode={field.type === 'integer' ? 'numeric' : undefined}
            list={options.length > 0 ? `${id}-options` : undefined}
            value={input.main}
            onChange={(e) => onChange({ main: e.target.value })}
            data-testid={`review-input-${field.key}`}
          />
          {options.length > 0 ? (
            <datalist id={`${id}-options`}>
              {options.map((o) => (
                <option key={o} value={o} />
              ))}
            </datalist>
          ) : null}
        </div>
      );
  }

  return (
    <div
      className={styles.fieldRow}
      data-invalid={invalid}
      data-changed={changed}
      data-testid={`review-field-${field.key}`}
    >
      <label htmlFor={id} className={styles.fieldLabel}>
        {field.name}
        {field.required ? ' (required)' : ''}
        {changed ? <span className={sources.hint}> · corrected</span> : null}
      </label>
      {control}
      {errors.map((m, i) => (
        <p key={i} id={i === 0 ? errorId : undefined} className={styles.fieldError} role="alert">
          {m}
        </p>
      ))}
      <span id={hintId} className={styles.evidence}>
        {evidence.length > 0 ? (
          <>
            Read as
            {evidence.map((e, i) => (
              <span key={i}>
                <span className={styles.quote}>{e.text}</span>{' '}
                <button
                  type="button"
                  className={sources.linkButton}
                  onClick={() => onShowPage(e.page)}
                  aria-label={`Show page ${e.page}, where ${field.name} was read`}
                >
                  page {e.page}
                </button>
              </span>
            ))}
          </>
        ) : (
          <span className={styles.noEvidence}>No evidence quoted.</span>
        )}
        {fieldHint(field) ? <span>{fieldHint(field)}</span> : null}
      </span>
    </div>
  );
}
