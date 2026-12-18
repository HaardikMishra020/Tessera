'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import {
  REQUEST_KINDS,
  requestErrorMessage,
  type ProposalRequestKind,
  type ProposalView,
} from '@/lib/admin/assistant';
import admin from '../admin.module.css';
import { ApiErrorNotice } from '../api-error';
import { callJson, type ApiFailure } from '../client-api';
import styles from './assistant.module.css';

export interface AssistantRequestFormProps {
  /** Sources a mapping may be suggested for; empty when the user may not manage sources. */
  sources: { id: string; name: string }[];
}

/**
 * The assistant's request form (R6.9): what to propose, the instruction in plain language and,
 * for a mapping, the source. Generation runs in the request and takes a while, so the form says so
 * while it waits; the proposal opens when it is stored, valid or not.
 */
export function AssistantRequestForm({ sources }: AssistantRequestFormProps) {
  const router = useRouter();
  const [kind, setKind] = useState<ProposalRequestKind>('auto');
  const [instruction, setInstruction] = useState('');
  const [sourceId, setSourceId] = useState(sources[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const kinds = REQUEST_KINDS.filter((k) => k.value !== 'mapping' || sources.length > 0);
  const isMapping = kind === 'mapping';

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setFailure(null);
    const trimmed = instruction.trim();
    if (!isMapping && !trimmed) {
      setFailure({
        status: 0,
        message: 'Describe what you want the assistant to propose.',
        issues: [],
      });
      return;
    }
    setBusy(true);
    const result = await callJson<ProposalView>('/assistant/proposals', 'POST', {
      kind,
      ...(trimmed ? { instruction: trimmed } : {}),
      ...(isMapping ? { sourceId } : {}),
    });
    if (!result.ok) {
      setBusy(false);
      setFailure({ ...result, message: requestErrorMessage(result) });
      return;
    }
    router.push(`/admin/approvals/${encodeURIComponent(result.body.id)}`);
  }

  return (
    <form
      className={admin.form}
      onSubmit={(e) => void submit(e)}
      aria-busy={busy}
      data-testid="assistant-form"
    >
      <label>
        What should the assistant propose?
        <select
          value={kind}
          onChange={(e) => setKind(e.target.value as ProposalRequestKind)}
          disabled={busy}
          data-testid="assistant-kind"
        >
          {kinds.map((k) => (
            <option key={k.value} value={k.value}>
              {k.label}
            </option>
          ))}
        </select>
      </label>
      {isMapping ? (
        <label>
          Source
          <select
            value={sourceId}
            onChange={(e) => setSourceId(e.target.value)}
            disabled={busy}
            data-testid="assistant-source"
          >
            {sources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <label>
        {isMapping ? 'Anything the mapping should take into account (optional)' : 'Instruction'}
        <textarea
          rows={4}
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          disabled={busy}
          placeholder={
            isMapping
              ? 'For example: dates are day first'
              : 'For example: a page showing the total by category with a monthly trend'
          }
          data-testid="assistant-instruction"
        />
      </label>
      <p className={styles.muted}>
        The assistant sees your entity types, metrics, dimensions and widget types (and, for a
        mapping, up to 20 sample records with sensitive fields removed). It never sees credentials,
        users or other tenants. What it proposes is validated and waits for approval; nothing is
        created until someone approves it.
      </p>
      <div className={admin.actions}>
        <button
          type="submit"
          className={admin.button}
          disabled={busy}
          data-testid="assistant-submit"
        >
          {busy ? 'Generating…' : 'Ask the assistant'}
        </button>
        {busy ? (
          <span role="status" className={admin.status} data-testid="assistant-busy">
            The assistant is working on it; this can take up to a minute.
          </span>
        ) : null}
      </div>
      {failure ? (
        <div data-testid="assistant-error">
          <ApiErrorNotice message={failure.message} issues={failure.issues} />
        </div>
      ) : null}
    </form>
  );
}
