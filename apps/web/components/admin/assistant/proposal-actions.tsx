'use client';

import { checkProposal, PROPOSAL_KIND_OBJECTS } from '@tessera/schemas';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import type { ProposalView } from '@/lib/admin/assistant';
import admin from '../admin.module.css';
import { ApiErrorNotice } from '../api-error';
import { callJson, parseJsonText, type ApiFailure } from '../client-api';
import styles from './assistant.module.css';

export const APPROVE_CONFIRMATION =
  'Approve this proposal? Its objects are created as drafts (pages stay unpublished, a mapping becomes the source parser draft); nothing is published.';

/**
 * Edit, approve and reject for one proposal (R6.15 to R6.17), shown to holders of `ai.approve`.
 * The editor holds the stored proposal as JSON and checks it with the same schema check the API
 * runs, so schema errors show while typing; saving sends it to the API, which validates it again
 * against the tenant. Approval asks first, because it creates objects, and refreshes the page to
 * show the created drafts or the failure.
 */
export function ProposalActions({ proposal }: { proposal: ProposalView }) {
  const router = useRouter();
  const editable = proposal.status === 'proposed' || proposal.status === 'invalid';
  const initialText = useMemo(
    () => JSON.stringify(proposal.proposal ?? { explanation: '', objects: [] }, null, 2),
    [proposal.proposal],
  );
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(initialText);
  const [reason, setReason] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [busy, setBusy] = useState<'save' | 'approve' | 'reject' | null>(null);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const check = useMemo(() => {
    const parsed = parseJsonText(text);
    if (!parsed.ok) return { syntax: parsed.message, issues: [] };
    const result = checkProposal(parsed.value, {
      allowedKinds: PROPOSAL_KIND_OBJECTS[proposal.kind],
      sourceId: proposal.sourceId ?? undefined,
    });
    return { syntax: null, issues: result.issues };
  }, [text, proposal.kind, proposal.sourceId]);

  if (!editable) return null;

  async function send(
    mode: 'save' | 'approve' | 'reject',
    method: 'PUT' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<boolean> {
    setFailure(null);
    setNotice(null);
    setBusy(mode);
    const result = await callJson<ProposalView>(path, method, body);
    setBusy(null);
    if (!result.ok) {
      setFailure(result);
      router.refresh();
      return false;
    }
    router.refresh();
    return true;
  }

  const base = `/assistant/proposals/${encodeURIComponent(proposal.id)}`;

  async function save(): Promise<void> {
    const parsed = parseJsonText(text);
    if (!parsed.ok) {
      setFailure({ status: 0, message: parsed.message, issues: [] });
      return;
    }
    if (await send('save', 'PUT', base, { proposal: parsed.value })) {
      setEditing(false);
      setNotice('Saved and validated again; see the result above.');
    }
  }

  async function approve(): Promise<void> {
    if (!window.confirm(APPROVE_CONFIRMATION)) return;
    if (await send('approve', 'POST', `${base}/approve`))
      setNotice('Approved: the drafts are listed above.');
  }

  async function reject(): Promise<void> {
    const trimmed = reason.trim();
    if (await send('reject', 'POST', `${base}/reject`, trimmed ? { reason: trimmed } : {})) {
      setRejecting(false);
      setNotice('Rejected.');
    }
  }

  return (
    <section className={styles.actionsPanel} aria-label="Review" data-testid="proposal-actions">
      <h2>Review</h2>
      <div className={admin.actions}>
        {proposal.status === 'proposed' ? (
          <button
            type="button"
            className={admin.button}
            onClick={() => void approve()}
            disabled={busy !== null || editing}
            data-testid="proposal-approve"
          >
            {busy === 'approve' ? 'Approving…' : 'Approve and create drafts'}
          </button>
        ) : (
          <span className={styles.muted}>
            An invalid proposal cannot be approved; edit it until it validates, or reject it.
          </span>
        )}
        <button
          type="button"
          className={`${admin.button} ${admin.secondary}`}
          onClick={() => {
            setEditing((e) => !e);
            setText(initialText);
          }}
          disabled={busy !== null}
          aria-expanded={editing}
          data-testid="proposal-edit"
        >
          {editing ? 'Cancel editing' : 'Edit'}
        </button>
        <button
          type="button"
          className={`${admin.button} ${admin.secondary}`}
          onClick={() => setRejecting((r) => !r)}
          disabled={busy !== null}
          aria-expanded={rejecting}
          data-testid="proposal-reject-open"
        >
          Reject
        </button>
      </div>
      {editing ? (
        <div className={admin.form} data-testid="proposal-editor">
          <label>
            Proposal (explanation and objects, as JSON)
            <textarea
              className={admin.code}
              rows={24}
              spellCheck={false}
              value={text}
              onChange={(e) => setText(e.target.value)}
              aria-describedby="proposal-editor-check"
              data-testid="proposal-editor-text"
            />
          </label>
          <div id="proposal-editor-check" data-testid="proposal-editor-check">
            {check.syntax ? (
              <p className={styles.issueText}>{check.syntax}</p>
            ) : check.issues.length > 0 ? (
              <ul className={styles.issues}>
                {check.issues.map((i, n) => (
                  <li key={`${i.path}-${n}`}>
                    <code>{i.path || '(proposal)'}</code>: {i.message}
                  </li>
                ))}
              </ul>
            ) : (
              <p className={styles.muted}>
                Passes the schemas. Saving validates it against this tenant again.
              </p>
            )}
          </div>
          <div className={admin.actions}>
            <button
              type="button"
              className={admin.button}
              onClick={() => void save()}
              disabled={busy !== null || check.syntax !== null}
              data-testid="proposal-save"
            >
              {busy === 'save' ? 'Saving…' : 'Save and validate'}
            </button>
          </div>
        </div>
      ) : null}
      {rejecting ? (
        <div className={admin.form} data-testid="proposal-reject-form">
          <label>
            Reason (kept with the proposal for audit)
            <textarea
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              data-testid="proposal-reject-reason"
            />
          </label>
          <div className={admin.actions}>
            <button
              type="button"
              className={`${admin.button} ${admin.secondary}`}
              onClick={() => void reject()}
              disabled={busy !== null}
              data-testid="proposal-reject"
            >
              {busy === 'reject' ? 'Rejecting…' : 'Reject proposal'}
            </button>
          </div>
        </div>
      ) : null}
      {notice ? (
        <p role="status" className={admin.status} data-testid="proposal-notice">
          {notice}
        </p>
      ) : null}
      {failure ? <ApiErrorNotice message={failure.message} issues={failure.issues} /> : null}
    </section>
  );
}
