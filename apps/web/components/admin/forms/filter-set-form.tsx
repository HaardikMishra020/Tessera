'use client';

import { useState } from 'react';
import {
  FILTER_TYPES,
  formatDefaultValue,
  parseDefaultValue,
  recordsOf,
  stringOf,
  type FilterSetDraft,
  type PageFilterDraft,
  type PickerOption,
} from '@/lib/admin/config-object-forms';
import { moveItem, removeItem, replaceItem, withOptional } from '@/lib/admin/forms';
import type { DocumentFormProps } from './document-editor';
import formStyles from './forms.module.css';
import { FieldError, ListItem, SelectInput, TextInput } from './inputs';

export interface FilterSetFormProps extends DocumentFormProps<FilterSetDraft> {
  /** The tenant's dimensions, for the dimension dropdown of each filter. */
  dimensions: readonly PickerOption[];
  /** True on the edit screen: the key names the object and cannot change. */
  keyReadOnly?: boolean;
}

/**
 * The default value of one filter, typed as JSON (`["North", "South"]`, `12`) or as plain text.
 * The text is kept while the person types; it is reset only when the stored value changes from
 * elsewhere, such as a row moving.
 */
function DefaultValueInput({
  value,
  onChange,
  error,
  testId,
}: {
  value: unknown;
  onChange: (next: unknown) => void;
  error: string | undefined;
  testId: string;
}) {
  const [text, setText] = useState(() => formatDefaultValue(value));
  const [seen, setSeen] = useState<unknown>(value);
  // Adjusting state while rendering (React's pattern for a prop change): typing changes the value
  // and the text together, so only a value that no longer matches the text resets it.
  if (seen !== value) {
    setSeen(value);
    if (JSON.stringify(parseDefaultValue(text)) !== JSON.stringify(value))
      setText(formatDefaultValue(value));
  }
  return (
    <TextInput
      label="Default value (optional)"
      value={text}
      onChange={(next) => {
        setText(next);
        onChange(parseDefaultValue(next));
      }}
      hint='Text, or JSON such as ["North", "South"].'
      error={error}
      testId={testId}
    />
  );
}

/**
 * The filter set form (Spec 09, R9.15): key, name and filter rows, each a dimension from the
 * tenant's dimensions, a filter type, a label and an optional default value.
 */
export function FilterSetForm({
  value,
  onChange,
  errors,
  dimensions,
  keyReadOnly = false,
}: FilterSetFormProps) {
  const filters = recordsOf<PageFilterDraft>(value.filters);
  const setFilters = (next: PageFilterDraft[]) => onChange({ ...value, filters: next });

  return (
    <>
      <div className={formStyles.row}>
        <TextInput
          label="Key"
          value={stringOf(value.key)}
          onChange={(key) => onChange({ ...value, key })}
          readOnly={keyReadOnly}
          error={errors['key']}
          hint={keyReadOnly ? 'The key names the filter set and cannot change.' : undefined}
          testId="filter-set-key"
        />
        <TextInput
          label="Name"
          value={stringOf(value.name)}
          onChange={(name) => onChange({ ...value, name })}
          error={errors['name']}
          testId="filter-set-name"
        />
      </div>
      <fieldset className={formStyles.fieldset}>
        <legend>Filters</legend>
        <FieldError message={errors['filters']} testId="filter-set-filters-error" />
        {filters.length === 0 ? (
          <p className={formStyles.hint}>A filter set needs at least one filter.</p>
        ) : null}
        {filters.map((filter, i) => {
          const path = `filters.${i}`;
          const testId = `filter-${i}`;
          const set = (next: PageFilterDraft) => setFilters(replaceItem(filters, i, next));
          return (
            <ListItem
              key={i}
              title={`Filter ${i + 1}${stringOf(filter.label) ? `: ${stringOf(filter.label)}` : ''}`}
              index={i}
              count={filters.length}
              onMove={(to) => setFilters(moveItem(filters, i, to))}
              onRemove={() => setFilters(removeItem(filters, i))}
              testId={testId}
            >
              <div className={formStyles.row}>
                {dimensions.length > 0 ? (
                  <SelectInput
                    label="Dimension"
                    value={stringOf(filter.dimension)}
                    onChange={(dimension) => set({ ...filter, dimension })}
                    options={dimensions}
                    error={errors[`${path}.dimension`]}
                    testId={`${testId}-dimension`}
                  />
                ) : (
                  <TextInput
                    label="Dimension"
                    value={stringOf(filter.dimension)}
                    onChange={(dimension) => set({ ...filter, dimension })}
                    hint="No dimensions are listed for you; type the dimension key."
                    error={errors[`${path}.dimension`]}
                    testId={`${testId}-dimension`}
                  />
                )}
                <SelectInput
                  label="Type"
                  value={stringOf(filter.type)}
                  onChange={(type) => set({ ...filter, type })}
                  options={FILTER_TYPES}
                  error={errors[`${path}.type`]}
                  testId={`${testId}-type`}
                />
                <TextInput
                  label="Label"
                  value={stringOf(filter.label)}
                  onChange={(label) => set({ ...filter, label })}
                  error={errors[`${path}.label`]}
                  testId={`${testId}-label`}
                />
                <DefaultValueInput
                  value={filter.default}
                  onChange={(next) => set(withOptional(filter, 'default', next))}
                  error={errors[`${path}.default`]}
                  testId={`${testId}-default`}
                />
              </div>
            </ListItem>
          );
        })}
        <div>
          <button
            type="button"
            className={formStyles.small}
            onClick={() => setFilters([...filters, { dimension: '', type: 'in', label: '' }])}
            data-testid="filter-set-add-filter"
          >
            Add a filter
          </button>
        </div>
      </fieldset>
    </>
  );
}
