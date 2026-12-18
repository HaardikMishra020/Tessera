'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { seededHref } from '@/lib/admin/modules';
import type { ModuleEnableResult, ModuleView, SeededObjectView } from '@/lib/admin/types';
import styles from './admin.module.css';
import { ApiErrorNotice } from './api-error';
import { callJson, type ApiFailure } from './client-api';

/**
 * Enable or disable one customer module for the tenant (Spec 06, R6.3 to R6.5). Enabling shows
 * what the first enable seeded as drafts, with a link to each; disabling asks first and says that
 * the module's data and configuration are kept. Platform modules are always on.
 */
export function ModuleToggle({ module }: { module: ModuleView }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [seeded, setSeeded] = useState<SeededObjectView[] | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  if (!module.canDisable) {
    return <span data-testid={`module-${module.key}-always-on`}>Always on</span>;
  }

  async function enable(): Promise<void> {
    setBusy(true);
    setFailure(null);
    setStatus(null);
    const result = await callJson<ModuleEnableResult>(
      `/modules/${encodeURIComponent(module.key)}/enable`,
      'POST',
    );
    setBusy(false);
    if (!result.ok) {
      setFailure(result);
      return;
    }
    setSeeded(result.body.seeded);
    setStatus(`${module.name} is enabled.`);
    router.refresh();
  }

  async function disable(): Promise<void> {
    const question =
      `Disable ${module.name}? Its pages and menu entries disappear from the portal and its ` +
      'widget types from the builder. Its data and configuration are kept, and enabling it again ' +
      'restores them unchanged.';
    if (!window.confirm(question)) return;
    setBusy(true);
    setFailure(null);
    setSeeded(null);
    const result = await callJson<ModuleView>(
      `/modules/${encodeURIComponent(module.key)}/disable`,
      'POST',
    );
    setBusy(false);
    if (!result.ok) {
      setFailure(result);
      return;
    }
    setStatus(`${module.name} is disabled. Its data and configuration are kept.`);
    router.refresh();
  }

  return (
    <div className={styles.actions}>
      {module.enabled ? (
        <button
          type="button"
          className={`${styles.button} ${styles.secondary}`}
          onClick={() => void disable()}
          disabled={busy}
          data-testid={`module-${module.key}-disable`}
        >
          {busy ? 'Disabling…' : 'Disable'}
        </button>
      ) : (
        <button
          type="button"
          className={styles.button}
          onClick={() => void enable()}
          disabled={busy}
          data-testid={`module-${module.key}-enable`}
        >
          {busy ? 'Enabling…' : 'Enable'}
        </button>
      )}
      {status ? (
        <span role="status" className={styles.status} data-testid={`module-${module.key}-status`}>
          {status}
        </span>
      ) : null}
      {seeded ? <SeededList objects={seeded} moduleKey={module.key} /> : null}
      {failure ? <ApiErrorNotice message={failure.message} issues={failure.issues} /> : null}
    </div>
  );
}

function SeededList({ objects, moduleKey }: { objects: SeededObjectView[]; moduleKey: string }) {
  if (objects.length === 0) {
    return (
      <p data-testid={`module-${moduleKey}-seeded`}>
        Nothing new was seeded: the module&apos;s pages and menus were kept from before.
      </p>
    );
  }
  return (
    <div data-testid={`module-${moduleKey}-seeded`}>
      <p>Seeded as drafts, not published:</p>
      <ul>
        {objects.map((o) => (
          <li key={`${o.kind}:${o.key}`}>
            {o.kind} <Link href={seededHref(o)}>{o.key}</Link>
            {o.outcome === 'exists' ? ' (already existed, left unchanged)' : ''}
          </li>
        ))}
      </ul>
    </div>
  );
}
