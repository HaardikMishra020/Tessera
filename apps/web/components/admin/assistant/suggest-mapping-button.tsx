'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { requestErrorMessage, type ProposalView } from '@/lib/admin/assistant';
import admin from '../admin.module.css';
import { ApiErrorNotice } from '../api-error';
import { callJson, type ApiFailure } from '../client-api';

/**
 * "Suggest a mapping" on a source without a parser (R6.18): asks the assistant for a `mapping`
 * proposal from the source's sample records to the chosen entity type and opens it for review.
 */
export function SuggestMappingButton({
  sourceId,
  entityType,
}: {
  sourceId: string;
  entityType: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ApiFailure | null>(null);

  async function run(): Promise<void> {
    setFailure(null);
    setBusy(true);
    const result = await callJson<ProposalView>('/assistant/proposals', 'POST', {
      kind: 'mapping',
      sourceId,
      ...(entityType ? { entityType } : {}),
    });
    if (!result.ok) {
      setBusy(false);
      setFailure({ ...result, message: requestErrorMessage(result) });
      return;
    }
    router.push(`/admin/approvals/${encodeURIComponent(result.body.id)}`);
  }

  return (
    <div className={admin.actions}>
      <button
        type="button"
        className={`${admin.button} ${admin.secondary}`}
        onClick={() => void run()}
        disabled={busy}
        aria-busy={busy}
        data-testid="suggest-mapping"
      >
        {busy ? 'Suggesting a mapping…' : 'Suggest a mapping'}
      </button>
      {busy ? (
        <span role="status" className={admin.status}>
          The assistant is reading the sample records; this can take up to a minute.
        </span>
      ) : null}
      {failure ? <ApiErrorNotice message={failure.message} issues={failure.issues} /> : null}
    </div>
  );
}
