'use client';

import {
  newTransform,
  suggestSource,
  TRANSFORM_LABELS,
  TRANSFORM_OPS,
  type MappingLocale,
  type MappingRow,
  type RowTransform,
  type TransformOp,
} from '@/lib/admin/mapping-table';
import styles from './mapping-editor.module.css';
import { TransformForm } from './transform-form';

export interface RowPreview {
  /** The mapped value of the first previewed row, when a preview exists. */
  value: unknown;
  /** Rows of the preview with an error on this field. */
  errorCount: number;
  firstError: string | null;
}

export interface ColumnRowProps {
  row: MappingRow;
  sampleColumns: readonly string[];
  /** The first sample row, for showing what the chosen source column holds. */
  sampleRow: Record<string, unknown> | null;
  locale: MappingLocale;
  preview: RowPreview | null;
  onChange: (next: MappingRow) => void;
  onRemove: (() => void) | null;
}

type ToggleOp = 'trim' | 'upper' | 'lower';

const TOGGLE_OPS: readonly ToggleOp[] = ['trim', 'upper', 'lower'];

function isToggleOp(op: TransformOp): op is ToggleOp {
  return (TOGGLE_OPS as readonly TransformOp[]).includes(op);
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function withToggle(transforms: RowTransform[], op: ToggleOp, on: boolean): RowTransform[] {
  const without = transforms.filter((t) => !(t.ok && t.value.op === op));
  if (!on) return without;
  const entry: RowTransform = { ok: true, value: { op } };
  // Trim belongs before any parsing; the other toggles go after whatever is already there.
  return op === 'trim' ? [entry, ...without] : [...without, entry];
}

/** One target field of the mapping: its source column, transforms and the first preview value. */
export function ColumnRow({
  row,
  sampleColumns,
  sampleRow,
  locale,
  preview,
  onChange,
  onRemove,
}: ColumnRowProps) {
  const sources = [...new Set([...sampleColumns, ...(row.source ? [row.source] : [])])];
  const suggestion =
    row.source === null && row.field ? suggestSource(row.field, sampleColumns) : null;
  const sampleValue = row.source !== null && sampleRow ? sampleRow[row.source] : undefined;
  const hasToggle = (op: ToggleOp) => row.transforms.some((t) => t.ok && t.value.op === op);
  const setTransforms = (transforms: RowTransform[]) => onChange({ ...row, transforms });
  const previewHasError = preview !== null && preview.errorCount > 0;

  return (
    <tr data-testid={`mapping-row-${row.target}`}>
      <td className={styles.targetCell}>
        <span className={styles.targetKey}>{row.target}</span>
        <span className={styles.targetMeta}>
          {row.field ? (
            <>
              <span>{row.field.name}</span>
              <span className={styles.tag}>{row.field.type}</span>
              {row.field.required ? (
                <span className={`${styles.tag} ${styles.tagRequired}`}>required</span>
              ) : null}
            </>
          ) : (
            <span className={`${styles.tag} ${styles.tagUnknown}`}>not a field of this type</span>
          )}
        </span>
      </td>
      <td className={styles.sourceCell}>
        <select
          className={styles.input}
          aria-label={`Source column for ${row.target}`}
          value={row.source ?? ''}
          onChange={(e) => onChange({ ...row, source: e.target.value || null })}
          data-testid={`mapping-source-${row.target}`}
        >
          <option value="">None</option>
          {sources.map((column) => (
            <option key={column} value={column}>
              {column}
            </option>
          ))}
        </select>
        {sampleValue !== undefined ? (
          <div className={styles.sample} title="First sample row">
            {cellText(sampleValue) || '(empty)'}
          </div>
        ) : null}
        {suggestion ? (
          <div className={styles.suggest}>
            <button
              type="button"
              className={styles.linkButton}
              onClick={() => onChange({ ...row, source: suggestion })}
            >
              Use “{suggestion}”
            </button>
          </div>
        ) : null}
      </td>
      <td className={styles.transformsCell}>
        <div
          className={styles.toggles}
          role="group"
          aria-label={`Text transforms for ${row.target}`}
        >
          {TOGGLE_OPS.map((op) => (
            <button
              key={op}
              type="button"
              className={styles.toggle}
              aria-pressed={hasToggle(op)}
              onClick={() => setTransforms(withToggle(row.transforms, op, !hasToggle(op)))}
            >
              {TRANSFORM_LABELS[op]}
            </button>
          ))}
        </div>
        {row.transforms.some((t) => !t.ok || !isToggleOp(t.value.op)) ? (
          <ol className={styles.transformList}>
            {row.transforms.map((transform, i) => {
              if (transform.ok && isToggleOp(transform.value.op)) return null;
              const remove = () => setTransforms(row.transforms.filter((_, n) => n !== i));
              return (
                <li
                  key={i}
                  className={`${styles.transform} ${transform.ok ? '' : styles.transformInvalid}`}
                >
                  <span className={styles.transformHead}>
                    {transform.ok
                      ? TRANSFORM_LABELS[transform.value.op]
                      : 'Transform the table cannot read'}
                  </span>
                  <button
                    type="button"
                    className={styles.remove}
                    aria-label={`Remove transform ${i + 1} of ${row.target}`}
                    onClick={remove}
                  >
                    ×
                  </button>
                  {transform.ok ? (
                    <div className={styles.transformBody}>
                      <TransformForm
                        value={transform.value}
                        sampleColumns={sampleColumns}
                        onChange={(value) =>
                          setTransforms(
                            row.transforms.map((t, n) => (n === i ? { ok: true, value } : t)),
                          )
                        }
                      />
                    </div>
                  ) : (
                    <pre className={styles.raw}>
                      {transform.message}
                      {'\n'}
                      {JSON.stringify(transform.raw)}
                    </pre>
                  )}
                </li>
              );
            })}
          </ol>
        ) : null}
        <select
          className={styles.addSelect}
          aria-label={`Add a transform to ${row.target}`}
          value=""
          onChange={(e) => {
            const op = e.target.value as TransformOp | '';
            if (op === '') return;
            setTransforms([...row.transforms, { ok: true, value: newTransform(op, locale) }]);
          }}
        >
          <option value="">Add transform…</option>
          {TRANSFORM_OPS.filter((op) => !isToggleOp(op)).map((op) => (
            <option key={op} value={op}>
              {TRANSFORM_LABELS[op]}
            </option>
          ))}
        </select>
      </td>
      <td
        className={`${styles.previewCell} ${previewHasError ? styles.previewError : ''}`}
        data-testid={`mapping-preview-value-${row.target}`}
      >
        {preview === null ? (
          <span className={styles.previewEmpty}>—</span>
        ) : (
          <>
            {cellText(preview.value) || <span className={styles.previewEmpty}>(empty)</span>}
            {previewHasError ? (
              <span className={styles.previewErrorCount}>
                {preview.errorCount} {preview.errorCount === 1 ? 'row' : 'rows'} with errors
                {preview.firstError ? `: ${preview.firstError}` : ''}
              </span>
            ) : null}
          </>
        )}
      </td>
      <td>
        {onRemove ? (
          <button
            type="button"
            className={styles.remove}
            aria-label={`Remove column ${row.target}`}
            onClick={onRemove}
          >
            ×
          </button>
        ) : null}
      </td>
    </tr>
  );
}
