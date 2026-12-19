import '@/app/(portal)/portal.css';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import admin from '@/components/admin/admin.module.css';
import styles from '@/components/admin/assistant/assistant.module.css';
import { ProposedPagePreview } from '@/components/admin/assistant/page-preview';
import { ProposalActions } from '@/components/admin/assistant/proposal-actions';
import { PreviewTable } from '@/components/admin/mapping-editor/preview-table';
import { tenantGate } from '@/components/admin/tenant-gate';
import { adminGetOptional } from '@/lib/admin/api';
import {
  createdObjectHref,
  formatWhen,
  issuesForObject,
  objectKey,
  objectKindLabel,
  objectSummary,
  pendingReferences,
  proposalLevelIssues,
  requestKindLabel,
  statusLabel,
  type ProposalIssueView,
  type ProposalView,
} from '@/lib/admin/assistant';
import { adminSession, hasPermission } from '@/lib/admin/session';
import { loadUserNames } from '@/lib/admin/user-names';
import { TitleBar } from '@/components/admin/shell/title-bar';

function IssueList({ issues, testId }: { issues: readonly ProposalIssueView[]; testId: string }) {
  if (issues.length === 0) return null;
  return (
    <ul className={styles.issues} data-testid={testId}>
      {issues.map((i, n) => (
        <li key={`${i.path}-${n}`}>
          <code>{i.path || '(proposal)'}</code>: {i.message}
        </li>
      ))}
    </ul>
  );
}

/**
 * `/admin/approvals/<id>` (Spec 06, R6.14 to R6.17): one proposal with its explanation, each
 * object with what approval would do, its validation issues beside the object and a preview (a
 * page on the builder's grid with live data, a mapping as the parser preview of the source's
 * sample records, other objects as a summary and their JSON), then edit, approve and reject for
 * holders of `ai.approve`. After approval it links to each draft it created.
 */
export default async function ProposalPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await adminSession();
  const gate = tenantGate(session, ['ai.approve', 'ai.generate']);
  if (gate) return gate;
  const proposal = await adminGetOptional<ProposalView>(
    `/assistant/proposals/${encodeURIComponent(id)}`,
  );
  if (!proposal) notFound();
  const names = await loadUserNames(session);
  const nameOf = (userId: string | null) => (userId ? (names.get(userId) ?? userId) : 'unknown');
  const { validation } = proposal;
  const objects = proposal.proposal?.objects ?? [];
  const pending = pendingReferences(objects, validation.objects);
  const general = proposalLevelIssues(validation.issues);
  const canApprove = hasPermission(session, 'ai.approve');

  return (
    <>
      <TitleBar
        title={
          <>
            Proposal: {requestKindLabel(proposal.kind).toLowerCase()}{' '}
            <span
              className={styles.badge}
              data-status={proposal.status}
              data-testid="proposal-status"
            >
              {statusLabel(proposal.status)}
            </span>
          </>
        }
        breadcrumb={[
          { label: 'AI' },
          { label: 'Approvals', href: '/admin/approvals' },
          { label: 'Proposal' },
        ]}
        actions={
          hasPermission(session, 'ai.generate') ? (
            <Link href="/admin/assistant">Assistant</Link>
          ) : undefined
        }
      />
      <dl className={admin.facts}>
        <div>
          <dt>Instruction</dt>
          <dd data-testid="proposal-instruction">{proposal.instruction || '(none)'}</dd>
        </div>
        <div>
          <dt>Requested</dt>
          <dd>
            {formatWhen(proposal.createdAt)} by {nameOf(proposal.requestedBy.id)}
          </dd>
        </div>
        {proposal.reviewedAt ? (
          <div>
            <dt>Reviewed</dt>
            <dd>
              {formatWhen(proposal.reviewedAt)} by {nameOf(proposal.reviewedBy)}
            </dd>
          </div>
        ) : null}
        {proposal.model ? (
          <div>
            <dt>Model</dt>
            <dd>
              {proposal.provider} {proposal.model}, {proposal.attempts} attempt
              {proposal.attempts === 1 ? '' : 's'}
            </dd>
          </div>
        ) : null}
      </dl>

      {proposal.approvalError ? (
        <div className={admin.alert} role="alert" data-testid="proposal-approval-error">
          <strong>The last approval failed and nothing was created: </strong>
          {proposal.approvalError.message}
          {proposal.approvalError.object ? (
            <p>
              Failing object: {objectKindLabel(proposal.approvalError.object.kind)}{' '}
              <code>{proposal.approvalError.object.key}</code> (object{' '}
              {proposal.approvalError.object.index + 1}).
            </p>
          ) : null}
          <IssueList issues={proposal.approvalError.issues} testId="proposal-approval-issues" />
        </div>
      ) : null}
      {proposal.error ? (
        <div className={admin.alert} role="alert" data-testid="proposal-error">
          The assistant could not produce a proposal: {proposal.error.message}
        </div>
      ) : null}
      {proposal.status === 'rejected' ? (
        <p className={admin.status} data-testid="proposal-rejected">
          Rejected{proposal.reason ? `: ${proposal.reason}` : ' without a reason'}.
        </p>
      ) : null}
      {proposal.createdObjects && proposal.createdObjects.length > 0 ? (
        <section data-testid="proposal-created">
          <h2>Created as drafts</h2>
          <p>Nothing was published. Review each draft and publish it where it lives.</p>
          <ul className={styles.links}>
            {proposal.createdObjects.map((c) => {
              const href = createdObjectHref(c);
              const label = `${objectKindLabel(c.kind)} ${c.key} (${c.action === 'create' ? 'created' : 'updated'}, version ${c.version})`;
              return (
                <li key={`${c.kind}-${c.key}-${c.index}`}>
                  {href ? (
                    <Link href={href} data-testid={`proposal-created-${c.kind}-${c.key}`}>
                      {label}
                    </Link>
                  ) : (
                    label
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      <h2>Explanation</h2>
      <p data-testid="proposal-explanation">
        {proposal.proposal?.explanation || 'The assistant gave no explanation.'}
      </p>
      <p className={admin.status} data-testid="proposal-validation">
        {validation.valid
          ? 'Validation passed: every object passes its schema and the checks against this tenant.'
          : `Validation found ${validation.issues.length} issue${validation.issues.length === 1 ? '' : 's'}.`}
      </p>
      <IssueList issues={general} testId="proposal-issues" />
      {validation.warnings.length > 0 ? (
        <>
          <h3>Warnings</h3>
          <ul data-testid="proposal-warnings">
            {validation.warnings.map((w, n) => (
              <li key={`${w.path}-${n}`}>
                <code>{w.path || '(proposal)'}</code>: {w.message}
              </li>
            ))}
          </ul>
        </>
      ) : null}

      <h2>Objects</h2>
      {objects.length === 0 ? <p className={styles.muted}>No objects were proposed.</p> : null}
      {objects.map((object, index) => {
        const outcome = validation.objects.find((o) => o.index === index);
        const issues = issuesForObject(validation.issues, index);
        const key = outcome?.key ?? objectKey(object);
        return (
          <article
            key={index}
            className={styles.object}
            data-testid={`proposal-object-${index}`}
            data-kind={object.kind}
            data-has-issues={issues.length > 0 ? 'true' : 'false'}
            aria-labelledby={`proposal-object-${index}-title`}
          >
            <h3 id={`proposal-object-${index}-title`}>
              {objectKindLabel(object.kind)} <code>{key || '(no key)'}</code>
              {outcome ? (
                <span className={styles.muted} data-testid={`proposal-object-${index}-action`}>
                  {' '}
                  ({outcome.action === 'create' ? 'create' : 'update an existing one'})
                </span>
              ) : null}
            </h3>
            <ul>
              {objectSummary(object).map((line, n) => (
                <li key={n}>{line}</li>
              ))}
            </ul>
            <IssueList issues={issues} testId={`proposal-object-${index}-issues`} />
            {object.kind === 'page' ? (
              <ProposedPagePreview
                document={object.document}
                pending={pending}
                testId={`proposal-object-${index}-preview`}
              />
            ) : null}
            {object.kind === 'mapping' ? (
              validation.mappingPreview ? (
                <PreviewTable preview={validation.mappingPreview} />
              ) : (
                <p className={styles.muted}>No preview: the mapping did not validate.</p>
              )
            ) : null}
            <details>
              <summary>JSON</summary>
              <pre className={`${admin.code} ${styles.json}`}>
                {JSON.stringify(object.document, null, 2)}
              </pre>
            </details>
          </article>
        );
      })}

      {canApprove ? <ProposalActions proposal={proposal} /> : null}
    </>
  );
}
