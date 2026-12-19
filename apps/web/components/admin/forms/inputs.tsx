'use client';

import type { ReactNode } from 'react';
import formStyles from './forms.module.css';

/**
 * Small labelled inputs for the configuration forms (Spec 09). Each shows the server's message
 * for its path under the input (R9.5) and carries `data-testid` for the end-to-end tests.
 */

export function FieldError({
  message,
  testId,
}: {
  message?: string | undefined;
  testId?: string | undefined;
}) {
  if (!message) return null;
  return (
    <span role="alert" className={formStyles.fieldError} data-testid={testId}>
      {message}
    </span>
  );
}

interface BaseProps {
  label: string;
  error?: string | undefined;
  hint?: ReactNode;
  testId?: string | undefined;
}

export function TextInput({
  label,
  value,
  onChange,
  error,
  hint,
  testId,
  placeholder,
  readOnly,
  required,
}: BaseProps & {
  value: string | undefined;
  onChange: (next: string) => void;
  placeholder?: string;
  readOnly?: boolean;
  required?: boolean;
}) {
  return (
    <label className={formStyles.label}>
      {label}
      <input
        type="text"
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        readOnly={readOnly}
        required={required}
        aria-invalid={error ? true : undefined}
        data-testid={testId}
      />
      {hint ? <span className={formStyles.hint}>{hint}</span> : null}
      <FieldError message={error} testId={testId ? `${testId}-error` : undefined} />
    </label>
  );
}

export function TextArea({
  label,
  value,
  onChange,
  error,
  hint,
  testId,
  rows = 3,
}: BaseProps & { value: string | undefined; onChange: (next: string) => void; rows?: number }) {
  return (
    <label className={formStyles.label}>
      {label}
      <textarea
        value={value ?? ''}
        rows={rows}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={error ? true : undefined}
        data-testid={testId}
      />
      {hint ? <span className={formStyles.hint}>{hint}</span> : null}
      <FieldError message={error} testId={testId ? `${testId}-error` : undefined} />
    </label>
  );
}

export interface Option {
  value: string;
  label: string;
}

export function SelectInput({
  label,
  value,
  onChange,
  options,
  error,
  hint,
  testId,
  emptyLabel,
}: BaseProps & {
  value: string | undefined;
  onChange: (next: string) => void;
  options: readonly Option[];
  /** When set, an empty first option with this label; choosing it sends `''`. */
  emptyLabel?: string;
}) {
  const known = options.some((o) => o.value === value);
  return (
    <label className={formStyles.label}>
      {label}
      <select
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={error ? true : undefined}
        data-testid={testId}
      >
        {emptyLabel !== undefined || !value ? (
          <option value="">{emptyLabel ?? 'Choose…'}</option>
        ) : null}
        {value && !known ? <option value={value}>{value} (not found)</option> : null}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {hint ? <span className={formStyles.hint}>{hint}</span> : null}
      <FieldError message={error} testId={testId ? `${testId}-error` : undefined} />
    </label>
  );
}

export function NumberInput({
  label,
  value,
  onChange,
  error,
  hint,
  testId,
  min,
  max,
  step,
}: BaseProps & {
  value: number | undefined;
  onChange: (next: number | undefined) => void;
  min?: number;
  max?: number;
  step?: number;
}) {
  return (
    <label className={formStyles.label}>
      {label}
      <input
        type="number"
        value={value ?? ''}
        min={min}
        max={max}
        step={step}
        onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))}
        aria-invalid={error ? true : undefined}
        data-testid={testId}
      />
      {hint ? <span className={formStyles.hint}>{hint}</span> : null}
      <FieldError message={error} testId={testId ? `${testId}-error` : undefined} />
    </label>
  );
}

export function CheckboxInput({
  label,
  checked,
  onChange,
  testId,
}: {
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  testId?: string | undefined;
}) {
  return (
    <label className={formStyles.check}>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        data-testid={testId}
      />
      {label}
    </label>
  );
}

/**
 * A titled item of a list editor with move up, move down and remove buttons (R9.8, R9.14).
 */
export function ListItem({
  title,
  index,
  count,
  onMove,
  onRemove,
  children,
  testId,
}: {
  title: string;
  index: number;
  count: number;
  onMove: (to: number) => void;
  onRemove: () => void;
  children: ReactNode;
  testId?: string | undefined;
}) {
  return (
    <div className={formStyles.item} data-testid={testId}>
      <div className={formStyles.itemHeader}>
        <span>{title}</span>
        <span className={formStyles.itemActions}>
          <button
            type="button"
            className={formStyles.small}
            disabled={index === 0}
            onClick={() => onMove(index - 1)}
            aria-label={`Move ${title} up`}
          >
            ↑
          </button>
          <button
            type="button"
            className={formStyles.small}
            disabled={index === count - 1}
            onClick={() => onMove(index + 1)}
            aria-label={`Move ${title} down`}
          >
            ↓
          </button>
          <button
            type="button"
            className={formStyles.small}
            onClick={onRemove}
            aria-label={`Remove ${title}`}
            data-testid={testId ? `${testId}-remove` : undefined}
          >
            Remove
          </button>
        </span>
      </div>
      {children}
    </div>
  );
}
