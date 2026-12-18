'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { Menu, Page } from '@tessera/schemas';
import {
  addMenuEntry,
  documentJson,
  parseDocumentJson,
  type DocumentIssue,
  type MenuPosition,
  type WidgetTypeLookup,
} from '@/lib/admin/builder-document';
import adminStyles from '../admin.module.css';
import styles from './builder.module.css';

/**
 * A modal panel over the builder: labelled by its heading, focus moved into it on open and back
 * to where it was on close, Escape closes it.
 */
function Dialog({
  title,
  testId,
  onClose,
  children,
}: {
  title: string;
  testId: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    const first = panel.current?.querySelector<HTMLElement>(
      'textarea, input, select, button:not([disabled])',
    );
    first?.focus();
    return () => {
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, []);
  return (
    <div className={styles.backdrop}>
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        className={styles.dialog}
        data-testid={testId}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          }
        }}
      >
        <h2 id={`${id}-title`}>{title}</h2>
        {children}
      </div>
    </div>
  );
}

function IssueList({ issues, testId }: { issues: readonly DocumentIssue[]; testId: string }) {
  return (
    <div role="alert" className={adminStyles.alert} data-testid={testId}>
      <ul>
        {issues.map((i, n) => (
          <li key={`${i.path}-${n}`}>
            <code>{i.path || '(document)'}</code>: {i.message}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The JSON view (R4.12): the same document as text. Applying text that passes `pageSchema`
 * replaces the canvas as one undo step; broken JSON or schema errors are listed and nothing
 * changes. Widget problems a save would refuse are listed after applying, as a reminder.
 */
export function JsonDialog({
  document,
  lookup,
  lockedKey,
  onApply,
  onClose,
}: {
  document: Page;
  lookup: WidgetTypeLookup;
  /** The saved page's key, which the JSON may not change; null for a page never saved. */
  lockedKey: string | null;
  onApply: (page: Page, widgetIssues: DocumentIssue[]) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState(() => documentJson(document));
  const [issues, setIssues] = useState<DocumentIssue[]>([]);
  return (
    <Dialog title="Page document (JSON)" testId="builder-json-dialog" onClose={onClose}>
      <p className={styles.hint}>
        Edit the document directly. Applying it replaces the canvas; undo brings the previous
        version back.
      </p>
      <label className={styles.field}>
        Document
        <textarea
          className={styles.jsonText}
          value={text}
          onChange={(e) => setText(e.target.value)}
          spellCheck={false}
          data-testid="builder-json-text"
        />
      </label>
      {issues.length > 0 ? <IssueList issues={issues} testId="builder-json-issues" /> : null}
      <div className={adminStyles.actions}>
        <button
          type="button"
          className={adminStyles.button}
          onClick={() => {
            const result = parseDocumentJson(text, lookup, { lockedKey });
            if (!result.ok) {
              setIssues(result.issues);
              return;
            }
            onApply(result.page, result.widgetIssues);
          }}
          data-testid="builder-json-apply"
        >
          Apply to the canvas
        </button>
        <button
          type="button"
          className={`${adminStyles.button} ${adminStyles.secondary}`}
          onClick={onClose}
          data-testid="builder-json-cancel"
        >
          Cancel
        </button>
      </div>
    </Dialog>
  );
}

export interface MenuDialogResult {
  menu: Menu;
  changed: boolean;
}

/**
 * Adds the page to the tenant menu (R4.11): label and position among the top-level items, then
 * one confirmation that saves the menu draft and, for a user who may publish, publishes it.
 */
export function MenuDialog({
  menu,
  menuKey,
  page,
  canPublish,
  pagePublished,
  busy,
  onConfirm,
  onClose,
}: {
  menu: Menu | null;
  menuKey: string;
  page: Page;
  canPublish: boolean;
  pagePublished: boolean;
  busy: boolean;
  onConfirm: (result: MenuDialogResult) => void;
  onClose: () => void;
}) {
  const items = menu?.items ?? [];
  const [label, setLabel] = useState(page.title ?? page.key);
  const [position, setPosition] = useState('end');
  const [issues, setIssues] = useState<DocumentIssue[]>([]);

  const positionOf = (value: string): MenuPosition => {
    if (value === 'start') return { at: 'start' };
    if (value.startsWith('after:')) return { at: 'after', index: Number(value.slice(6)) };
    return { at: 'end' };
  };

  return (
    <Dialog title="Add the page to the menu" testId="builder-menu-dialog" onClose={onClose}>
      <label className={styles.field}>
        Label in the menu
        <input
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          data-testid="builder-menu-label"
        />
      </label>
      <label className={styles.field}>
        Position
        <select
          value={position}
          onChange={(e) => setPosition(e.target.value)}
          data-testid="builder-menu-position"
        >
          <option value="start">First</option>
          {items.map((item, i) => (
            <option key={`${i}:${item.label}`} value={`after:${i}`}>
              After {item.label}
            </option>
          ))}
          <option value="end">Last</option>
        </select>
      </label>
      <p className={styles.hint}>
        {canPublish
          ? 'This saves the menu as a new draft and publishes it, together with any unpublished changes already in the menu draft.'
          : 'This saves the menu as a new draft. Someone with the pages.publish permission must publish it before people see the entry.'}
        {pagePublished ? '' : ' The page itself is not published yet; publish it too.'}
      </p>
      {issues.length > 0 ? <IssueList issues={issues} testId="builder-menu-issues" /> : null}
      <div className={adminStyles.actions}>
        <button
          type="button"
          className={adminStyles.button}
          disabled={busy}
          onClick={() => {
            const result = addMenuEntry(
              menu,
              menuKey,
              { label, pageKey: page.key },
              positionOf(position),
            );
            if (!result.ok) {
              setIssues(result.issues);
              return;
            }
            onConfirm({ menu: result.menu, changed: result.changed });
          }}
          data-testid="builder-menu-confirm"
        >
          {busy ? 'Saving…' : canPublish ? 'Add and publish the menu' : 'Add to the menu draft'}
        </button>
        <button
          type="button"
          className={`${adminStyles.button} ${adminStyles.secondary}`}
          onClick={onClose}
          data-testid="builder-menu-cancel"
        >
          Cancel
        </button>
      </div>
    </Dialog>
  );
}
