import Link from 'next/link';
import styles from '@/components/admin/admin.module.css';
import { ActionButton } from '@/components/admin/action-button';
import { tenantGate } from '@/components/admin/tenant-gate';
import { adminGet } from '@/lib/admin/api';
import { adminSession, hasPermission, portalUrl } from '@/lib/admin/session';
import type { OnboardingStepView, OnboardingView } from '@/lib/admin/types';
import { TitleBar } from '@/components/admin/shell/title-bar';

const STATUS_LABEL: Record<OnboardingStepView['status'], string> = {
  done: 'Done',
  todo: 'Not started',
  not_needed: 'Not needed',
};

/**
 * The onboarding checklist (Spec 05, R5.1 to R5.3): the eight steps of the product vision, each
 * with its status computed from the tenant's state, the counts behind it and a link to the screen
 * that completes it. Step 6 can be marked not needed by a user who may manage modules.
 */
export default async function OnboardingPage() {
  const session = await adminSession();
  const gate = tenantGate(session, ['users.manage']);
  if (gate) return gate;
  const view = await adminGet<OnboardingView>('/onboarding');
  const canMark = hasPermission(session, 'modules.manage');
  const portal = portalUrl(session, '/');

  return (
    <>
      <TitleBar
        title="Onboarding"
        breadcrumb={[{ label: 'Settings' }, { label: 'Onboarding' }]}
        description={
          <span data-testid="onboarding-progress">
            {view.completed} of {view.total} steps complete
            {view.tenant ? ` for ${view.tenant.name} (${view.tenant.slug})` : ''}.
          </span>
        }
      />
      <progress value={view.completed} max={view.total} aria-label="Onboarding progress" />
      <p>
        Portal:{' '}
        <a href={portal} data-testid="onboarding-portal-url">
          {portal}
        </a>
      </p>
      <div className={styles.tableWrap}>
        <table className={styles.table} data-testid="onboarding-steps">
          <thead>
            <tr>
              <th>Step</th>
              <th>Status</th>
              <th>Evidence</th>
              <th>Next</th>
            </tr>
          </thead>
          <tbody>
            {view.steps.map((step) => (
              <tr
                key={step.key}
                data-testid={`onboarding-step-${step.key}`}
                data-status={step.status}
              >
                <td>
                  <strong>
                    {step.position}. {step.title}
                  </strong>
                  <p className={styles.status}>{step.description}</p>
                </td>
                <td data-testid={`onboarding-status-${step.key}`}>
                  {STATUS_LABEL[step.status]}
                  {step.notNeeded && step.status === 'not_needed' ? (
                    <p className={styles.status}>
                      Marked by {step.notNeeded.actorType.replace('_', ' ')} on{' '}
                      {step.notNeeded.at.slice(0, 10)}
                    </p>
                  ) : null}
                </td>
                <td>{step.detail}</td>
                <td>
                  {step.surface === 'portal' ? (
                    <a href={portalUrl(session, step.href)}>Open the portal</a>
                  ) : (
                    <Link href={step.href}>Open</Link>
                  )}
                  {step.optional && canMark && step.status !== 'done' ? (
                    step.status === 'not_needed' ? (
                      <ActionButton
                        label="Mark as needed"
                        method="DELETE"
                        path={`/onboarding/steps/${step.key}/not-needed`}
                        secondary
                        testId={`onboarding-needed-${step.key}`}
                        successText="Marked as needed"
                      />
                    ) : (
                      <ActionButton
                        label="Mark not needed"
                        method="POST"
                        path={`/onboarding/steps/${step.key}/not-needed`}
                        secondary
                        testId={`onboarding-not-needed-${step.key}`}
                        successText="Marked not needed"
                      />
                    )
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
