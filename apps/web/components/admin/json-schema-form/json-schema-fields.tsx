'use client';

import { useState } from 'react';
import {
  getAt,
  SECRET_MASK,
  setAt,
  variantDefaults,
  type FormField,
  type JsonField,
  type ListField,
  type RecordField,
  type UnionField,
} from '@/lib/admin/json-schema-form';
import { parseJsonText } from '../client-api';
import styles from './json-schema-form.module.css';

export interface JsonSchemaFieldsProps {
  /** The field tree from `jsonSchemaForm`. */
  fields: readonly FormField[];
  /** The document being edited. */
  value: unknown;
  onChange: (next: unknown) => void;
  /**
   * Prefix of every test id: inputs are `<prefix>-field-<path>`, fieldsets
   * `<prefix>-fieldset-<path>`. Defaults to `form`.
   */
  testIdPrefix?: string;
  /** Messages keyed by dotted path, shown beside the field (R4.7), e.g. from a Zod issue path. */
  errors?: Readonly<Record<string, string>>;
}

const NO_ERRORS: Readonly<Record<string, string>> = {};

/**
 * The inputs of a form generated from a JSON Schema (R2.16, R4.7): one input per field, nested
 * objects as fieldsets, discriminated unions as a kind select that reveals the variant's fields,
 * records and lists as small editors, free values as JSON text, and secrets as password inputs
 * that say when the stored secret is kept. Fetches nothing; the caller owns the document.
 */
export function JsonSchemaFields({
  fields,
  value,
  onChange,
  testIdPrefix = 'form',
  errors = NO_ERRORS,
}: JsonSchemaFieldsProps) {
  return (
    <>
      {fields.map((field) => (
        <FieldInput
          key={field.path}
          field={field}
          document={value}
          onChange={onChange}
          prefix={testIdPrefix}
          errors={errors}
        />
      ))}
    </>
  );
}

interface JsonState {
  text: string;
  document: unknown;
  error: string | null;
}

interface FieldInputProps {
  field: FormField;
  document: unknown;
  onChange: (next: unknown) => void;
  /** Prefix of every test id: `<prefix>-field-<path>`, `<prefix>-fieldset-<path>`. */
  prefix: string;
  errors: Readonly<Record<string, string>>;
}

function labelText(field: FormField): string {
  return field.required ? `${field.label} (required)` : field.label;
}

/** The schema's message for a field, shown beside it (R4.7). */
function ErrorText({ message }: { message: string | undefined }) {
  return message ? (
    <span className={`${styles.hint} ${styles.error}`} role="alert">
      {message}
    </span>
  ) : null;
}

function FieldInput({ field, document, onChange, prefix, errors }: FieldInputProps) {
  const current = getAt(document, field.path);
  const set = (next: unknown) => onChange(setAt(document, field.path, next));
  const testId = `${prefix}-field-${field.path}`;
  const error = <ErrorText message={errors[field.path]} />;
  const hint = field.description ? <span className={styles.hint}>{field.description}</span> : null;
  const childProps = { document, onChange, prefix, errors };

  switch (field.kind) {
    case 'string': {
      if (field.enumValues) {
        return (
          <label className={styles.field}>
            {labelText(field)}
            <select
              value={typeof current === 'string' ? current : ''}
              onChange={(e) => set(e.target.value === '' ? undefined : e.target.value)}
              data-testid={testId}
            >
              {!field.required || current === undefined ? (
                <option value="">{field.default ? `Default (${field.default})` : 'Not set'}</option>
              ) : null}
              {field.enumValues.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
            {error}
            {hint}
          </label>
        );
      }
      const text =
        typeof current === 'string' ? current : current === undefined ? '' : String(current);
      const common = {
        value: text,
        onChange: (e: { target: { value: string } }) =>
          set(e.target.value === '' ? undefined : e.target.value),
        placeholder: field.default ?? '',
        spellCheck: false,
        autoComplete: 'off',
        'data-testid': testId,
      };
      return (
        <label className={styles.field}>
          {labelText(field)}
          {field.multiline ? (
            <textarea {...common} />
          ) : (
            <input type={field.secret ? 'password' : 'text'} {...common} />
          )}
          {field.secret && current === SECRET_MASK ? (
            <span className={styles.hint}>
              The stored secret is kept as it is unless you type a new value.
            </span>
          ) : null}
          {error}
          {hint}
        </label>
      );
    }
    case 'number':
      return (
        <label className={styles.field}>
          {labelText(field)}
          <input
            type="number"
            value={typeof current === 'number' ? current : ''}
            step={field.integer ? 1 : 'any'}
            min={field.min}
            max={field.max}
            placeholder={field.default !== undefined ? String(field.default) : ''}
            onChange={(e) => set(e.target.value === '' ? undefined : Number(e.target.value))}
            data-testid={testId}
          />
          {error}
          {hint}
        </label>
      );
    case 'boolean':
      return (
        <label className={styles.checkbox}>
          <input
            type="checkbox"
            checked={current === true}
            onChange={(e) => set(e.target.checked)}
            data-testid={testId}
          />
          {field.label}
          {error}
          {hint}
        </label>
      );
    case 'object':
      return (
        <fieldset className={styles.fieldset} data-testid={`${prefix}-fieldset-${field.path}`}>
          <legend>{labelText(field)}</legend>
          {error}
          {hint}
          {field.fields.map((child) => (
            <FieldInput key={child.path} field={child} {...childProps} />
          ))}
        </fieldset>
      );
    case 'union':
      return <UnionInput field={field} {...childProps} />;
    case 'record':
      return <RecordInput field={field} {...childProps} />;
    case 'list':
      return <ListInput field={field} {...childProps} />;
    case 'json':
      return <JsonInput field={field} {...childProps} />;
  }
}

function UnionInput({
  field,
  document,
  onChange,
  prefix,
  errors,
}: FieldInputProps & { field: UnionField }) {
  const current = getAt(document, field.path);
  const selected = getAt(current, field.discriminator);
  const variant = field.variants.find((v) => v.value === selected) ?? null;
  return (
    <fieldset className={styles.fieldset} data-testid={`${prefix}-fieldset-${field.path}`}>
      <legend>{labelText(field)}</legend>
      <ErrorText message={errors[field.path]} />
      {field.description ? <span className={styles.hint}>{field.description}</span> : null}
      <label className={styles.field}>
        Kind
        <select
          value={variant?.value ?? ''}
          onChange={(e) => {
            const next = field.variants.find((v) => v.value === e.target.value);
            onChange(setAt(document, field.path, next ? variantDefaults(field, next) : undefined));
          }}
          data-testid={`${prefix}-field-${field.path}.${field.discriminator}`}
        >
          {!field.required || variant === null ? <option value="">Not set</option> : null}
          {field.variants.map((v) => (
            <option key={v.value} value={v.value}>
              {v.label}
            </option>
          ))}
        </select>
      </label>
      {variant?.fields.map((child) => (
        <FieldInput
          key={child.path}
          field={child}
          document={document}
          onChange={onChange}
          prefix={prefix}
          errors={errors}
        />
      ))}
    </fieldset>
  );
}

interface Pair {
  key: string;
  value: string;
}

function pairsOf(value: unknown): Pair[] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return [];
  return Object.entries(value as Record<string, unknown>).map(([key, v]) => ({
    key,
    value: v === undefined || v === null ? '' : String(v),
  }));
}

/** Key/value editor for `z.record(z.string(), z.string())` fields such as headers or query parameters. */
function RecordInput({
  field,
  document,
  onChange,
  prefix,
  errors,
}: FieldInputProps & { field: RecordField }) {
  const current = getAt(document, field.path);
  const [state, setState] = useState<{ source: unknown; pairs: Pair[] }>(() => ({
    source: current,
    pairs: pairsOf(current),
  }));
  // Another editor (the JSON view) replaced the record: re-derive the rows from it.
  if (state.source !== current) setState({ source: current, pairs: pairsOf(current) });

  const emit = (pairs: Pair[]) => {
    const record: Record<string, unknown> = {};
    for (const pair of pairs) {
      if (pair.key === '') continue;
      record[pair.key] = field.valueKind === 'number' ? Number(pair.value) : pair.value;
    }
    const next = Object.keys(record).length > 0 ? record : undefined;
    setState({ source: next, pairs });
    onChange(setAt(document, field.path, next));
  };
  const testId = `${prefix}-field-${field.path}`;
  return (
    <fieldset className={styles.fieldset} data-testid={testId}>
      <legend>{labelText(field)}</legend>
      <ErrorText message={errors[field.path]} />
      {field.description ? <span className={styles.hint}>{field.description}</span> : null}
      <div className={styles.pairs}>
        {state.pairs.map((pair, i) => (
          <div className={styles.pair} key={i}>
            <input
              aria-label={`${field.label} key ${i + 1}`}
              placeholder="name"
              value={pair.key}
              onChange={(e) =>
                emit(state.pairs.map((p, n) => (n === i ? { ...p, key: e.target.value } : p)))
              }
              data-testid={`${testId}-key-${i}`}
            />
            <input
              aria-label={`${field.label} value ${i + 1}`}
              placeholder="value"
              type={field.valueKind === 'number' ? 'number' : 'text'}
              value={pair.value}
              onChange={(e) =>
                emit(state.pairs.map((p, n) => (n === i ? { ...p, value: e.target.value } : p)))
              }
              data-testid={`${testId}-value-${i}`}
            />
            <button
              type="button"
              className={styles.linkButton}
              onClick={() => emit(state.pairs.filter((_, n) => n !== i))}
              aria-label={`Remove ${field.label} ${i + 1}`}
            >
              Remove
            </button>
          </div>
        ))}
      </div>
      <div>
        <button
          type="button"
          className={styles.linkButton}
          onClick={() => emit([...state.pairs, { key: '', value: '' }])}
          data-testid={`${testId}-add`}
        >
          Add {field.label.toLowerCase()} entry
        </button>
      </div>
    </fieldset>
  );
}

function ListInput({
  field,
  document,
  onChange,
  prefix,
  errors,
}: FieldInputProps & { field: ListField }) {
  const current = getAt(document, field.path);
  const items: unknown[] = Array.isArray(current) ? current : [];
  const emit = (next: unknown[]) =>
    onChange(setAt(document, field.path, next.length > 0 ? next : undefined));
  const testId = `${prefix}-field-${field.path}`;
  return (
    <fieldset className={styles.fieldset} data-testid={testId}>
      <legend>{labelText(field)}</legend>
      <ErrorText message={errors[field.path]} />
      {field.description ? <span className={styles.hint}>{field.description}</span> : null}
      <div className={styles.pairs}>
        {items.map((item, i) => (
          <div
            className={styles.pair}
            key={i}
            style={{ gridTemplateColumns: 'minmax(0, 1fr) auto' }}
          >
            <input
              aria-label={`${field.label} ${i + 1}`}
              type={field.itemKind === 'number' ? 'number' : 'text'}
              value={item === undefined || item === null ? '' : String(item)}
              onChange={(e) =>
                emit(
                  items.map((v, n) =>
                    n === i
                      ? field.itemKind === 'number'
                        ? Number(e.target.value)
                        : e.target.value
                      : v,
                  ),
                )
              }
              data-testid={`${testId}.${i}`}
            />
            <button
              type="button"
              className={styles.linkButton}
              onClick={() => emit(items.filter((_, n) => n !== i))}
              aria-label={`Remove ${field.label} ${i + 1}`}
            >
              Remove
            </button>
          </div>
        ))}
      </div>
      <div>
        <button
          type="button"
          className={styles.linkButton}
          onClick={() => emit([...items, field.itemKind === 'number' ? 0 : ''])}
          data-testid={`${testId}-add`}
        >
          Add {field.label.toLowerCase()} item
        </button>
      </div>
    </fieldset>
  );
}

/** A value the form has no inputs for (free JSON such as a request body), edited as text. */
function JsonInput({
  field,
  document,
  onChange,
  prefix,
  errors,
}: FieldInputProps & { field: JsonField }) {
  const current = getAt(document, field.path);
  const [state, setState] = useState<JsonState>(() => ({
    text: current === undefined ? '' : JSON.stringify(current, null, 2),
    document: current,
    error: null,
  }));
  if (state.document !== current)
    setState({
      text: current === undefined ? '' : JSON.stringify(current, null, 2),
      document: current,
      error: null,
    });
  const onText = (text: string) => {
    if (text.trim() === '') {
      setState({ text, document: undefined, error: null });
      onChange(setAt(document, field.path, undefined));
      return;
    }
    const parsed = parseJsonText(text);
    if (!parsed.ok) {
      setState({ text, document: current, error: parsed.message });
      return;
    }
    setState({ text, document: parsed.value, error: null });
    onChange(setAt(document, field.path, parsed.value));
  };
  return (
    <label className={styles.field}>
      {labelText(field)} (JSON)
      <textarea
        value={state.text}
        onChange={(e) => onText(e.target.value)}
        spellCheck={false}
        aria-invalid={state.error !== null}
        className={state.error ? styles.jsonInvalid : undefined}
        data-testid={`${prefix}-field-${field.path}`}
      />
      {state.error ? (
        <span className={`${styles.hint} ${styles.error}`} role="alert">
          {state.error}
        </span>
      ) : (
        <ErrorText message={errors[field.path]} />
      )}
      {field.description ? <span className={styles.hint}>{field.description}</span> : null}
    </label>
  );
}
