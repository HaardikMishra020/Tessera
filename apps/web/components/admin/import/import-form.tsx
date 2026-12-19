'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import {
  buildBundle,
  IMPORT_KIND_OPTIONS,
  importSignature,
  memberLabel,
  objectHref,
  problemRows,
  resultRows,
  sendImport,
  summarise,
  type ImportKind,
  type ImportOutcome,
  type ImportReportRow,
} from '@/lib/admin/import';
import styles from '../admin.module.css';
import { ApiErrorNotice } from '../api-error';
import formStyles from '../forms/forms.module.css';

const HINTS: Record<'bundle' | 'one', string> = {
  bundle:
    'One JSON object whose members are arrays: entityTypes, dimensions, metrics, pages, menus, filterSets and fxRates. Any member may be left out.',
  one: 'One JSON document of this kind, or an array of them.',
};

function ReportTable({ rows, testId }: { rows: readonly ImportReportRow[]; testId: string }) {
  return (
    <table className={styles.table} data-testid={testId}>
      <thead>
        <tr>
          <th scope="col">Kind</th>
          <th scope="col">Item</th>
          <th scope="col">Key</th>
          <th scope="col">Result</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r, n) => (
          <tr
            key={`${r.member}-${r.item}-${n}`}
            data-testid={`import-row-${r.member}-${r.item}`}
            data-outcome={r.outcome}
          >
            <td>{memberLabel(r.member)}</td>
            <td>item {r.item}</td>
            <td>
              <code>{r.key}</code>
            </td>
            <td>{r.text}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * The import screen (Spec 09, R9.26 to R9.29): paste one document, an array of one kind, or a
 * bundle; Check runs the import as a dry run and lists every document or problem; Create is
 * offered only after a Check of the same text and options succeeds, and lists what it created
 * with links to each object.
 */
export function ImportForm({ initialKind }: { initialKind: ImportKind }) {
  const router = useRouter();
  const [kind, setKind] = useState<ImportKind>(initialKind);
  const [text, setText] = useState('');
  const [replace, setReplace] = useState(false);
  const [busy, setBusy] = useState<'check' | 'create' | null>(null);
  const [outcome, setOutcome] = useState<ImportOutcome | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [checked, setChecked] = useState<string | null>(null);

  const mode = replace ? 'replace' : 'create';
  const signature = importSignature(text, kind, mode);
  const canCreate = checked === signature && busy === null;

  async function run(dryRun: boolean): Promise<void> {
    setLocalError(null);
    setOutcome(null);
    if (dryRun) setChecked(null);
    const built = buildBundle(text, kind);
    if (!built.ok) {
      setLocalError(built.message);
      return;
    }
    setBusy(dryRun ? 'check' : 'create');
    const result = await sendImport(
      (input, init) => fetch(input, init),
      built.bundle,
      mode,
      dryRun,
    );
    setBusy(null);
    setOutcome(result);
    if (dryRun) setChecked(result.ok ? signature : null);
    else {
      setChecked(null);
      if (result.ok) router.refresh();
    }
  }

  const created = outcome?.ok && !outcome.report.dryRun ? outcome.report : null;

  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        void run(true);
      }}
      data-testid="import-form"
    >
      <label className={formStyles.label}>
        What you are importing
        <select
          value={kind}
          onChange={(e) => setKind(e.target.value as ImportKind)}
          data-testid="import-kind"
        >
          {IMPORT_KIND_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      <label className={formStyles.label}>
        JSON
        <textarea
          name="document"
          value={text}
          rows={16}
          onChange={(e) => setText(e.target.value)}
          spellCheck={false}
          data-testid="import-text"
        />
        <span className={formStyles.hint}>{HINTS[kind === 'bundle' ? 'bundle' : 'one']}</span>
      </label>
      <label className={formStyles.check}>
        <input
          type="checkbox"
          checked={replace}
          onChange={(e) => setReplace(e.target.checked)}
          data-testid="import-replace"
        />
        Replace existing (update objects whose key already exists, instead of refusing them)
      </label>
      <p className={formStyles.hint}>
        Either every object is saved or none is. Pages, menus, filter sets and FX rate tables are
        saved as drafts; publish each from its own screen.
      </p>
      <div className={styles.actions}>
        <button
          type="submit"
          className={styles.button}
          disabled={busy !== null}
          data-testid="import-check"
        >
          {busy === 'check' ? 'Checking…' : 'Check'}
        </button>
        <button
          type="button"
          className={styles.button}
          disabled={!canCreate}
          onClick={() => void run(false)}
          data-testid="import-create"
        >
          {busy === 'create' ? 'Creating…' : replace ? 'Create and replace' : 'Create'}
        </button>
      </div>
      {!canCreate && busy === null && checked === null && !localError ? (
        <p className={formStyles.hint}>Check the text first; Create is offered once it passes.</p>
      ) : null}
      {localError ? (
        <p role="alert" className={styles.alert} data-testid="import-local-error">
          {localError}
        </p>
      ) : null}
      {outcome && !outcome.ok ? (
        <>
          <ApiErrorNotice message={outcome.message} issues={outcome.issues} />
          {outcome.problems.length > 0 ? (
            <>
              <p className={styles.status} data-testid="import-summary">
                {outcome.problems.length === 1
                  ? '1 problem; nothing was saved.'
                  : `${outcome.problems.length} problems; nothing was saved.`}
              </p>
              <ReportTable rows={problemRows(outcome.problems)} testId="import-problems" />
            </>
          ) : null}
        </>
      ) : null}
      {outcome?.ok ? (
        <>
          <p role="status" className={styles.status} data-testid="import-summary">
            {summarise(outcome.report)}
            {outcome.report.dryRun ? '. Nothing is saved until you press Create.' : '.'}
          </p>
          <ReportTable rows={resultRows(outcome.report)} testId="import-report" />
        </>
      ) : null}
      {created && created.results.length > 0 ? (
        <>
          <h2>Saved objects</h2>
          <ul data-testid="import-created">
            {created.results.map((r) => (
              <li key={`${r.member}-${r.item}`}>
                {memberLabel(r.member)}{' '}
                <Link
                  href={objectHref(r.member, r.key)}
                  data-testid={`import-link-${r.member}-${r.key}`}
                >
                  {r.key}
                </Link>{' '}
                ({r.action})
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </form>
  );
}
