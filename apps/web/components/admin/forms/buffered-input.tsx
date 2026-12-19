'use client';

import { useState, type ReactNode } from 'react';
import { FieldError } from './inputs';
import formStyles from './forms.module.css';

/**
 * A text input or text area over a parsed value (a list, a synonym map, a number). It keeps the
 * person's text while they type, so a trailing comma or `1.` is not lost to a parse and format
 * round trip, and takes the outside value again whenever it stops matching the text (a change
 * from the JSON tab, a reset).
 */
export function BufferedInput<V>({
  label,
  value,
  format,
  parse,
  onChange,
  multiline = false,
  rows = 3,
  error,
  hint,
  testId,
  placeholder,
}: {
  label: string;
  value: V;
  format: (value: V) => string;
  parse: (text: string) => V;
  onChange: (next: V) => void;
  multiline?: boolean;
  rows?: number;
  error?: string | undefined;
  hint?: ReactNode;
  testId?: string | undefined;
  placeholder?: string;
}) {
  const formatted = format(value);
  const [text, setText] = useState(formatted);
  const [seen, setSeen] = useState(formatted);
  // Adjusting state while rendering (React's pattern for a prop change): only an outside change
  // of the value that the text no longer stands for resets the text.
  if (formatted !== seen) {
    setSeen(formatted);
    if (format(parse(text)) !== formatted) setText(formatted);
  }

  function change(next: string): void {
    setText(next);
    onChange(parse(next));
  }

  return (
    <label className={formStyles.label}>
      {label}
      {multiline ? (
        <textarea
          value={text}
          rows={rows}
          onChange={(e) => change(e.target.value)}
          placeholder={placeholder}
          aria-invalid={error ? true : undefined}
          data-testid={testId}
        />
      ) : (
        <input
          type="text"
          value={text}
          onChange={(e) => change(e.target.value)}
          placeholder={placeholder}
          aria-invalid={error ? true : undefined}
          data-testid={testId}
        />
      )}
      {hint ? <span className={formStyles.hint}>{hint}</span> : null}
      <FieldError message={error} testId={testId ? `${testId}-error` : undefined} />
    </label>
  );
}
