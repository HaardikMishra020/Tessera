'use client';

import { useId } from 'react';
import type { Page } from '@tessera/schemas';
import { DATE_RANGE_PRESETS, PRESET_LABELS } from '@tessera/widgets';
import {
  applyPageSettings,
  pageFilterDefaultText,
  pageFilterTypesFor,
  withPageFilterDefault,
  type PageFilter,
  type PageFilterType,
  type PageSettingsPatch,
} from '@/lib/admin/builder-document';
import type { CatalogDimension } from '@/lib/admin/semantic-catalog';
import type { CatalogState } from './types';
import styles from './builder.module.css';
import { useBuffered } from './use-buffered';

export interface PageSettingsProps {
  document: Page;
  onChangeDocument: (next: Page) => void;
  catalog: CatalogState;
  /** Registered permission keys to choose from; null when the caller may not list them. */
  permissions: readonly string[] | null;
  /** Whether the key may still change (a page that has never been saved). */
  keyEditable: boolean;
}

const TYPE_LABELS: Record<PageFilterType, string> = {
  in: 'Choose several values',
  eq: 'Choose one value',
  date_range: 'Date range',
  between: 'Between',
};

/** A text input over one top-level page setting, committed after a pause or on blur. */
function SettingText({
  label,
  value,
  onCommit,
  testId,
  multiline = false,
  hint,
}: {
  label: string;
  value: string;
  onCommit: (text: string) => string;
  testId: string;
  multiline?: boolean;
  hint?: string;
}) {
  const buffered = useBuffered<string, string>(value, (v) => v, onCommit);
  const common = {
    value: buffered.value,
    onBlur: buffered.flush,
    'data-testid': testId,
  };
  return (
    <label className={styles.field}>
      {label}
      {multiline ? (
        <textarea {...common} rows={3} onChange={(e) => buffered.set(e.target.value)} />
      ) : (
        <input
          {...common}
          onChange={(e) => buffered.set(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') buffered.flush();
          }}
          autoComplete="off"
        />
      )}
      {hint ? <span className={styles.hint}>{hint}</span> : null}
    </label>
  );
}

function FilterRow({
  filter,
  index,
  dimensions,
  onChange,
  onRemove,
}: {
  filter: PageFilter;
  index: number;
  dimensions: readonly CatalogDimension[];
  onChange: (next: PageFilter) => void;
  onRemove: () => void;
}) {
  const prefix = `builder-page-filter-${index}`;
  const dimension = dimensions.find((d) => d.key === filter.dimension);
  const types = dimension ? pageFilterTypesFor(dimension) : [filter.type];
  const label = useBuffered<string, string>(
    filter.label,
    (v) => v,
    (text) => {
      const next = text.trim() === '' ? filter.label : text.trim();
      onChange({ ...filter, label: next });
      return next;
    },
  );
  const defaultText = useBuffered<PageFilter, string>(filter, pageFilterDefaultText, (text) => {
    const next = withPageFilterDefault(filter, text);
    onChange(next);
    return next;
  });

  return (
    <fieldset className={styles.fieldset} data-testid={prefix}>
      <legend>Filter {index + 1}</legend>
      <label className={styles.field}>
        Dimension
        <select
          value={filter.dimension}
          onChange={(e) => {
            const next = dimensions.find((d) => d.key === e.target.value);
            if (!next) return;
            const [type = 'in'] = pageFilterTypesFor(next);
            onChange({ dimension: next.key, type, label: next.label });
          }}
          data-testid={`${prefix}-dimension`}
        >
          {dimension ? null : <option value={filter.dimension}>{filter.dimension}</option>}
          {dimensions.map((d) => (
            <option key={d.key} value={d.key}>
              {d.label} ({d.entityTypeName})
            </option>
          ))}
        </select>
      </label>
      <label className={styles.field}>
        Control
        <select
          value={filter.type}
          onChange={(e) =>
            onChange(
              withPageFilterDefault(
                { ...filter, type: e.target.value as PageFilterType },
                pageFilterDefaultText(filter),
              ),
            )
          }
          data-testid={`${prefix}-type`}
        >
          {types.map((t) => (
            <option key={t} value={t}>
              {TYPE_LABELS[t]}
            </option>
          ))}
        </select>
      </label>
      <label className={styles.field}>
        Label
        <input
          value={label.value}
          onChange={(e) => label.set(e.target.value)}
          onBlur={label.flush}
          data-testid={`${prefix}-label`}
        />
      </label>
      {filter.type === 'date_range' ? (
        <label className={styles.field}>
          Starts with
          <select
            value={defaultText.value}
            onChange={(e) => defaultText.set(e.target.value, { immediate: true })}
            data-testid={`${prefix}-default`}
          >
            <option value="">All dates</option>
            {DATE_RANGE_PRESETS.map((p) => (
              <option key={p} value={p}>
                {PRESET_LABELS[p]}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <label className={styles.field}>
          {filter.type === 'in' ? 'Starts with values (separated by commas)' : 'Starts with value'}
          <input
            value={defaultText.value}
            onChange={(e) => defaultText.set(e.target.value)}
            onBlur={defaultText.flush}
            placeholder="None"
            data-testid={`${prefix}-default`}
          />
        </label>
      )}
      <button
        type="button"
        className={styles.linkButton}
        onClick={onRemove}
        data-testid={`${prefix}-remove`}
      >
        Remove filter
      </button>
    </fieldset>
  );
}

/**
 * Page settings (R4.8): title, description, key (until the page is first saved), the permission a
 * person needs to open the page, and the page filters the portal renders as the filter bar
 * (dimension from the catalog, control type, label, starting value). The live preview above the
 * canvas uses the same filter bar, so a filter set here can be tried at once.
 */
export function PageSettings({
  document,
  onChangeDocument,
  catalog,
  permissions,
  keyEditable,
}: PageSettingsProps) {
  const id = useId();
  const commit = (patch: PageSettingsPatch): Page => {
    const next = applyPageSettings(document, patch);
    onChangeDocument(next);
    return next;
  };
  const dimensions = catalog.status === 'ready' ? catalog.catalog.dimensions : [];
  const setFilters = (filters: PageFilter[]) => onChangeDocument({ ...document, filters });
  const permissionChoices = permissions
    ? [...new Set([document.permission, ...permissions])].sort()
    : null;

  return (
    <div className={styles.inspector} data-testid="builder-page-settings-panel">
      <h2>Page settings</h2>
      <SettingText
        label="Title"
        value={document.title ?? ''}
        onCommit={(text) => commit({ title: text }).title ?? ''}
        testId="builder-page-title"
      />
      <SettingText
        label="Description"
        value={document.description ?? ''}
        onCommit={(text) => commit({ description: text }).description ?? ''}
        testId="builder-page-description"
        multiline
      />
      {keyEditable ? (
        <SettingText
          label="Key"
          value={document.key}
          onCommit={(text) => commit({ key: text }).key}
          testId="builder-page-key"
          hint="Lower case letters, digits and underscores; part of the page address. Fixed once saved."
        />
      ) : null}
      {permissionChoices ? (
        <label className={styles.field}>
          Permission needed to open the page
          <select
            value={document.permission}
            onChange={(e) => commit({ permission: e.target.value })}
            data-testid="builder-page-permission"
          >
            {permissionChoices.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <SettingText
          label="Permission needed to open the page"
          value={document.permission}
          onCommit={(text) => commit({ permission: text }).permission}
          testId="builder-page-permission"
          hint="A registered permission key, such as pages.view."
        />
      )}
      <section aria-labelledby={`${id}-filters`}>
        <h3 id={`${id}-filters`} className={styles.subheading}>
          Page filters
        </h3>
        {document.filters.length === 0 ? (
          <p className={styles.hint}>No page filters. Filters apply to every widget on the page.</p>
        ) : null}
        {document.filters.map((filter, i) => (
          <FilterRow
            key={`${i}:${filter.dimension}`}
            filter={filter}
            index={i}
            dimensions={dimensions}
            onChange={(next) => setFilters(document.filters.map((f, n) => (n === i ? next : f)))}
            onRemove={() => setFilters(document.filters.filter((_, n) => n !== i))}
          />
        ))}
        {catalog.status === 'error' ? (
          <p className={styles.fieldError} role="alert">
            {catalog.message}
          </p>
        ) : null}
        <button
          type="button"
          className={styles.toolButton}
          disabled={dimensions.length === 0}
          onClick={() => {
            const used = new Set(document.filters.map((f) => f.dimension));
            const next = dimensions.find((d) => !used.has(d.key));
            if (!next) return;
            const [type = 'in'] = pageFilterTypesFor(next);
            setFilters([...document.filters, { dimension: next.key, type, label: next.label }]);
          }}
          data-testid="builder-page-filter-add"
        >
          Add page filter
        </button>
      </section>
    </div>
  );
}
