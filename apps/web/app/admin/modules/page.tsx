import styles from '@/components/admin/admin.module.css';
import { ModuleToggle } from '@/components/admin/module-toggle';
import { tenantGate } from '@/components/admin/tenant-gate';
import { adminGet } from '@/lib/admin/api';
import { contributionLines } from '@/lib/admin/modules';
import { adminSession } from '@/lib/admin/session';
import type { ModuleView } from '@/lib/admin/types';
import { TitleBar } from '@/components/admin/shell/title-bar';

/**
 * `/admin/modules` (Spec 06, R6.1 to R6.5): every module this deployment loads, with its state for
 * the tenant and what it contributes. Customer modules are enabled and disabled here; platform
 * modules are always on.
 */
export default async function ModulesPage() {
  const session = await adminSession();
  const gate = tenantGate(session, ['modules.manage']);
  if (gate) return gate;
  const modules = await adminGet<ModuleView[]>('/modules');
  return (
    <>
      <TitleBar
        title="Modules"
        breadcrumb={[{ label: 'Settings' }, { label: 'Modules' }]}
        description="Enabling a module seeds its pages and menus as drafts for you to review and publish. Disabling one hides its pages, menu entries and widget types and keeps its data and configuration."
      />
      <div className={styles.tableWrap}>
        <table className={styles.table} data-testid="module-list">
          <thead>
            <tr>
              <th>Module</th>
              <th>Contributes</th>
              <th>State</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {modules.map((m) => (
              <tr key={m.key} data-testid={`module-${m.key}`}>
                <td>
                  <strong>{m.name}</strong> <code>{m.key}</code> {m.version}
                  {m.platform ? (
                    <>
                      {' '}
                      <span data-testid={`module-${m.key}-platform`}>(platform)</span>
                    </>
                  ) : null}
                  {m.description ? <p>{m.description}</p> : null}
                </td>
                <td>
                  {contributionLines(m.contributes).map((line) => (
                    <div key={line.label}>
                      {line.label}: {line.keys.join(', ')}
                    </div>
                  ))}
                </td>
                <td data-testid={`module-${m.key}-state`}>{m.enabled ? 'Enabled' : 'Disabled'}</td>
                <td>
                  <ModuleToggle module={m} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
