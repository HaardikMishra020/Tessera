import Link from 'next/link';
import { ActAsSelect } from '@/components/admin/act-as-select';
import { ActionButton } from '@/components/admin/action-button';
import styles from '@/components/admin/admin.module.css';
import { CreateTenantForm } from '@/components/admin/create-tenant-form';
import { adminGet } from '@/lib/admin/api';
import { actingTenant, adminSession, hasPermission } from '@/lib/admin/session';
import type { OnboardingView, TenantOnboardingProgress, TenantView } from '@/lib/admin/types';
import { TitleBar } from '@/components/admin/shell/title-bar';

const SECTIONS = [
  [
    '/admin/entity-types',
    'Entity types',
    'Define what records look like, from an archetype or JSON.',
  ],
  ['/admin/uploads', 'Uploads', 'Upload CSV or XLSX files and map their columns to fields.'],
  ['/admin/semantic', 'Semantic', 'Dimensions and metrics the widgets query.'],
  ['/admin/pages', 'Pages', 'Draft, publish and roll back pages.'],
  ['/admin/menus', 'Menus', 'Draft and publish the navigation.'],
  ['/admin/users', 'Users and roles', 'Create users and assign roles.'],
  ['/admin/audit', 'Audit log', 'Who changed what, and when.'],
] as const;

/** Console entry: tenants on the platform host (R1.14, R1.36); the section list on a tenant host. */
export default async function AdminHome() {
  const session = await adminSession();
  if (session.kind === 'platform-anonymous' || session.kind === 'tenant-anonymous') return null;
  const tenant = actingTenant(session);

  if (session.kind === 'platform') {
    const [tenants, progress] = await Promise.all([
      adminGet<TenantView[]>('/platform/tenants'),
      adminGet<TenantOnboardingProgress[]>('/platform/onboarding'),
    ]);
    const progressOf = new Map(progress.map((p) => [p.tenantId, p]));
    return (
      <>
        <TitleBar
          title="Tenants"
          actions={
            <Link href="/admin/ai-usage" data-testid="platform-ai-usage">
              AI usage of every tenant
            </Link>
          }
        />
        <div className={styles.tableWrap}>
          <table className={styles.table} data-testid="tenant-list">
            <thead>
              <tr>
                <th>Slug</th>
                <th>Name</th>
                <th>Status</th>
                <th>Created</th>
                <th>Onboarding</th>
              </tr>
            </thead>
            <tbody>
              {tenants.map((t) => (
                <tr key={t.id} data-testid={`tenant-${t.slug}`}>
                  <td>{t.slug}</td>
                  <td>{t.name}</td>
                  <td>{t.status}</td>
                  <td>{t.createdAt.slice(0, 10)}</td>
                  <td>
                    <OnboardingLink slug={t.slug} progress={progressOf.get(t.id)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <h2>Act on a tenant</h2>
        <ActAsSelect
          tenants={tenants.map((t) => ({ slug: t.slug, name: t.name }))}
          actingSlug={tenant?.slug ?? null}
        />
        <h2>Create a tenant</h2>
        <CreateTenantForm />
      </>
    );
  }

  // New tenants see their onboarding progress first (R5.1); users without users.manage do not.
  const onboarding = hasPermission(session, 'users.manage')
    ? await adminGet<OnboardingView>('/onboarding')
    : null;
  return (
    <>
      <TitleBar title={tenant?.name ?? 'Administration'} />
      {onboarding && onboarding.completed < onboarding.total ? (
        <p className={styles.alert} data-testid="onboarding-callout">
          Onboarding: {onboarding.completed} of {onboarding.total} steps complete.{' '}
          <Link href="/admin/onboarding">Continue onboarding</Link>
        </p>
      ) : null}
      <div className={styles.cards}>
        {SECTIONS.map(([href, label, description]) => (
          <Link key={href} href={href} className={styles.card}>
            <strong>{label}</strong>
            <p className={styles.status}>{description}</p>
          </Link>
        ))}
      </div>
    </>
  );
}

/**
 * A tenant's onboarding progress in the platform tenant list. Following it acts on the tenant
 * (the existing act-as call) and opens its Onboarding page (R5.1, R5.4).
 */
function OnboardingLink({
  slug,
  progress,
}: {
  slug: string;
  progress: TenantOnboardingProgress | undefined;
}) {
  if (!progress) return <>Unknown</>;
  return (
    <ActionButton
      label={`${progress.completed} of ${progress.total}`}
      method="POST"
      path="/auth/platform/act-as"
      body={{ tenantSlug: slug }}
      secondary
      testId={`onboarding-open-${slug}`}
      nextHref="/admin/onboarding"
      successText="Opening onboarding"
    />
  );
}
