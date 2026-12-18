'use client';

import { useState, type FormEvent } from 'react';
import { displayNameSchema, keySchema, type Page } from '@tessera/schemas';
import adminStyles from '../admin.module.css';
import { Builder, type BuilderProps } from './builder';

/** The permission a blank page starts with; page settings change it. */
const DEFAULT_PERMISSION = 'pages.view';

export function blankPage(key: string, title: string): Page {
  return {
    kind: 'page',
    key,
    title,
    permission: DEFAULT_PERMISSION,
    filters: [],
    layout: { columns: 12 },
    widgets: [],
  };
}

/**
 * `/admin/pages/new/build` (R4.1): asks for the page's key and title, validated by the same
 * schemas as the page document, then opens the builder on a blank page. Nothing is stored until
 * the draft is saved. The other props pass through to the builder.
 */
export function NewPageBuilder({
  existingKeys,
  ...builder
}: { existingKeys: readonly string[] } & Omit<BuilderProps, 'initialDocument' | 'draftVersion'>) {
  const [started, setStarted] = useState<Page | null>(null);
  const [key, setKey] = useState('');
  const [title, setTitle] = useState('');
  const [errors, setErrors] = useState<{ key?: string; title?: string }>({});

  if (started) return <Builder initialDocument={started} draftVersion={null} {...builder} />;

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const next: { key?: string; title?: string } = {};
    const parsedKey = keySchema.safeParse(key.trim());
    const parsedTitle = displayNameSchema.safeParse(title.trim());
    if (!parsedKey.success) {
      next.key = parsedKey.error.issues[0]?.message ?? 'Enter a valid key';
    } else if (existingKeys.includes(parsedKey.data)) {
      next.key = `A page with the key "${parsedKey.data}" already exists; open it in the builder instead.`;
    }
    if (!parsedTitle.success) next.title = parsedTitle.error.issues[0]?.message ?? 'Enter a title';
    setErrors(next);
    if (next.key || next.title || !parsedKey.success || !parsedTitle.success) return;
    setStarted(blankPage(parsedKey.data, parsedTitle.data));
  };

  return (
    <>
      <h1>New page from blank</h1>
      <p>
        Choose the page&apos;s key (lower case letters, digits and underscores; it becomes part of
        the page address) and the title people see.
      </p>
      <form className={adminStyles.form} onSubmit={onSubmit} noValidate data-testid="builder-new">
        <label>
          Key
          <input
            name="key"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            aria-invalid={errors.key ? true : undefined}
            aria-describedby={errors.key ? 'builder-new-key-error' : undefined}
            data-testid="builder-new-key"
            autoComplete="off"
            required
          />
        </label>
        {errors.key ? (
          <p className={adminStyles.alert} id="builder-new-key-error" role="alert">
            {errors.key}
          </p>
        ) : null}
        <label>
          Title
          <input
            name="title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            aria-invalid={errors.title ? true : undefined}
            aria-describedby={errors.title ? 'builder-new-title-error' : undefined}
            data-testid="builder-new-title"
            required
          />
        </label>
        {errors.title ? (
          <p className={adminStyles.alert} id="builder-new-title-error" role="alert">
            {errors.title}
          </p>
        ) : null}
        <div className={adminStyles.actions}>
          <button type="submit" className={adminStyles.button} data-testid="builder-new-start">
            Open the builder
          </button>
        </div>
      </form>
    </>
  );
}
