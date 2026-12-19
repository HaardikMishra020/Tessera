'use client';

import { AGGREGATIONS, FILTER_OPS } from '@tessera/schemas';
import { useRef } from 'react';
import {
  errorAt,
  moveItem,
  removeItem,
  replaceItem,
  splitList,
  withOptional,
} from '@/lib/admin/forms';
import {
  entityTypeOf,
  fieldsForAggregation,
  FILTER_OP_LABELS,
  filterValueShape,
  formatFilterValue,
  insertAtCursor,
  isFormula,
  needsField,
  parseFilterValue,
  setAggregation,
  setFilterOp,
  setFormatKind,
  setMetricEntityType,
  switchMetricKind,
  type AggregateMetricDoc,
  type FilterDoc,
  type FormatDoc,
  type FormulaMetricDoc,
  type MetricDoc,
  type PickerEntityType,
  type PickerRef,
} from '@/lib/admin/metric-form';
import { BufferedInput } from './buffered-input';
import {
  DocumentEditor,
  type DocumentEditorProps,
  type DocumentFormProps,
} from './document-editor';
import { FieldError, ListItem, NumberInput, SelectInput, TextInput, type Option } from './inputs';
import formStyles from './forms.module.css';

export interface MetricFormProps extends DocumentFormProps<MetricDoc> {
  mode: 'create' | 'edit';
  entityTypes: readonly PickerEntityType[];
  dimensions: readonly PickerRef[];
  metrics: readonly PickerRef[];
}

const AGGREGATION_LABELS: Readonly<Record<string, string>> = {
  sum: 'Sum',
  count: 'Count of records',
  count_distinct: 'Count of distinct values',
  avg: 'Average',
  min: 'Minimum',
  max: 'Maximum',
};

const AGGREGATION_OPTIONS = AGGREGATIONS.map((a) => ({
  value: a,
  label: AGGREGATION_LABELS[a] ?? a,
}));
const OP_OPTIONS = FILTER_OPS.map((op) => ({ value: op, label: FILTER_OP_LABELS[op] ?? op }));
const FORMAT_OPTIONS = [
  { value: 'number', label: 'Number' },
  { value: 'money', label: 'Money' },
  { value: 'percent', label: 'Percent' },
];

const formatOne = (value: unknown): string => formatFilterValue(value);
const formatList = (value: unknown): string =>
  Array.isArray(value) ? value.map(formatFilterValue).join(', ') : formatFilterValue(value);
const parseList = (text: string): (string | number)[] => splitList(text).map(parseFilterValue);

/** The value input a filter's operator needs (R9.12). */
function FilterValue({
  filter,
  path,
  testId,
  errors,
  onChange,
}: {
  filter: FilterDoc;
  path: string;
  testId: string;
  errors: Readonly<Record<string, string>>;
  onChange: (next: FilterDoc) => void;
}) {
  const error = errorAt(errors, `${path}.value`, true);
  switch (filterValueShape(filter.op)) {
    case 'none':
      return null;
    case 'list':
      return (
        <BufferedInput
          label="Values"
          value={filter.value}
          format={formatList}
          parse={parseList}
          onChange={(value) => onChange({ ...filter, value })}
          hint="Comma separated."
          error={error}
          testId={`${testId}-values`}
        />
      );
    case 'range': {
      const range = Array.isArray(filter.value) ? (filter.value as unknown[]) : [];
      return (
        <>
          <BufferedInput
            label="From"
            value={range[0]}
            format={formatOne}
            parse={parseFilterValue}
            onChange={(low) => onChange({ ...filter, value: [low, range[1] ?? ''] })}
            error={error}
            testId={`${testId}-from`}
          />
          <BufferedInput
            label="To"
            value={range[1]}
            format={formatOne}
            parse={parseFilterValue}
            onChange={(high) => onChange({ ...filter, value: [range[0] ?? '', high] })}
            testId={`${testId}-to`}
          />
        </>
      );
    }
    case 'single':
      return (
        <BufferedInput
          label="Value"
          value={filter.value}
          format={formatOne}
          parse={parseFilterValue}
          onChange={(value) => onChange({ ...filter, value })}
          error={error}
          testId={`${testId}-value`}
        />
      );
  }
}

function Filters({
  filters,
  refOptions,
  errors,
  onChange,
}: {
  filters: FilterDoc[];
  refOptions: readonly Option[];
  errors: Readonly<Record<string, string>>;
  onChange: (next: FilterDoc[]) => void;
}) {
  return (
    <fieldset className={formStyles.fieldset} data-testid="metric-filters">
      <legend>Filters</legend>
      <span className={formStyles.hint}>Only records that match every filter are counted.</span>
      {filters.map((filter, index) => {
        const path = `filters.${index}`;
        const testId = `metric-filter-${index}`;
        return (
          <ListItem
            key={index}
            title={`Filter ${index + 1}`}
            index={index}
            count={filters.length}
            onMove={(to) => onChange(moveItem(filters, index, to))}
            onRemove={() => onChange(removeItem(filters, index))}
            testId={testId}
          >
            <div className={formStyles.row}>
              <SelectInput
                label="Dimension or metric"
                value={filter.ref}
                options={refOptions}
                onChange={(ref) => onChange(replaceItem(filters, index, { ...filter, ref }))}
                error={errors[`${path}.ref`]}
                testId={`${testId}-ref`}
              />
              <SelectInput
                label="Operator"
                value={filter.op}
                options={OP_OPTIONS}
                onChange={(op) => onChange(replaceItem(filters, index, setFilterOp(filter, op)))}
                error={errors[`${path}.op`]}
                testId={`${testId}-op`}
              />
              <FilterValue
                filter={filter}
                path={path}
                testId={testId}
                errors={errors}
                onChange={(next) => onChange(replaceItem(filters, index, next))}
              />
            </div>
          </ListItem>
        );
      })}
      <FieldError message={errors['filters']} testId="metric-filters-error" />
      <div>
        <button
          type="button"
          className={formStyles.small}
          onClick={() => onChange([...filters, { ref: '', op: 'eq', value: '' }])}
          data-testid="metric-filter-add"
        >
          Add filter
        </button>
      </div>
    </fieldset>
  );
}

/** Format kind, currency for money, and decimals (R9.13). */
function Format({
  format,
  errors,
  onChange,
}: {
  format: FormatDoc | undefined;
  errors: Readonly<Record<string, string>>;
  onChange: (next: FormatDoc | undefined) => void;
}) {
  return (
    <fieldset className={formStyles.fieldset} data-testid="metric-format">
      <legend>Format</legend>
      <div className={formStyles.row}>
        <SelectInput
          label="Show as"
          value={format?.kind}
          emptyLabel="Default"
          options={FORMAT_OPTIONS}
          onChange={(kind) => onChange(setFormatKind(format, kind))}
          error={errors['format.kind'] ?? errors['format']}
          testId="metric-format-kind"
        />
        {format?.kind === 'money' ? (
          <TextInput
            label="Currency"
            value={format.currency}
            onChange={(currency) =>
              onChange(withOptional(format, 'currency', currency.trim().toUpperCase()))
            }
            placeholder="GBP"
            error={errors['format.currency']}
            testId="metric-format-currency"
          />
        ) : null}
        {format ? (
          <NumberInput
            label="Decimals"
            value={format.decimals}
            min={0}
            max={6}
            step={1}
            onChange={(decimals) => onChange(withOptional(format, 'decimals', decimals))}
            error={errors['format.decimals']}
            testId="metric-format-decimals"
          />
        ) : null}
      </div>
    </fieldset>
  );
}

/** A formula box with a picker that inserts a metric key at the cursor (R9.11). */
function FormulaInput({
  value,
  metrics,
  error,
  onChange,
}: {
  value: string;
  metrics: readonly PickerRef[];
  error: string | undefined;
  onChange: (next: string) => void;
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  const selection = useRef({ start: value.length, end: value.length });

  function remember(): void {
    const el = box.current;
    if (el) selection.current = { start: el.selectionStart, end: el.selectionEnd };
  }

  function insert(key: string): void {
    if (!key) return;
    const { start, end } = selection.current;
    const next = insertAtCursor(value, key, start, end);
    onChange(next.text);
    selection.current = { start: next.cursor, end: next.cursor };
    requestAnimationFrame(() => {
      const el = box.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(next.cursor, next.cursor);
    });
  }

  return (
    <div className={formStyles.row}>
      <label className={formStyles.label}>
        Formula
        <textarea
          ref={box}
          value={value}
          rows={2}
          onChange={(e) => {
            onChange(e.target.value);
            selection.current = { start: e.target.selectionStart, end: e.target.selectionEnd };
          }}
          onSelect={remember}
          onKeyUp={remember}
          onClick={remember}
          placeholder="metric_a / metric_b"
          spellCheck={false}
          aria-invalid={error ? true : undefined}
          data-testid="metric-formula"
        />
        <span className={formStyles.hint}>Metric keys, numbers, + - * / and parentheses.</span>
        <FieldError message={error} testId="metric-formula-error" />
      </label>
      <SelectInput
        label="Insert metric"
        value=""
        emptyLabel="Choose a metric…"
        options={metrics.map((m) => ({ value: m.key, label: `${m.name} (${m.key})` }))}
        onChange={insert}
        testId="metric-formula-insert"
      />
    </div>
  );
}

/** The Form tab of a metric (Spec 09, R9.11 to R9.13). */
export function MetricForm({
  value,
  onChange,
  errors,
  mode,
  entityTypes,
  dimensions,
  metrics,
}: MetricFormProps) {
  const formula = isFormula(value);
  const otherMetrics = metrics.filter((m) => m.key !== value.key);

  function aggregateBody(doc: AggregateMetricDoc) {
    const type = entityTypeOf(entityTypes, doc.entityType);
    const fieldOptions = fieldsForAggregation(type?.fields ?? [], doc.aggregation).map((f) => ({
      value: f.key,
      label: `${f.name} (${f.key}, ${f.type})`,
    }));
    const refOptions: Option[] = [
      ...dimensions.map((d) => ({ value: d.key, label: `Dimension: ${d.name} (${d.key})` })),
      ...otherMetrics.map((m) => ({ value: m.key, label: `Metric: ${m.name} (${m.key})` })),
    ];
    return (
      <>
        <div className={formStyles.row}>
          <SelectInput
            label="Entity type"
            value={doc.entityType}
            options={entityTypes.map((t) => ({ value: t.key, label: `${t.name} (${t.key})` }))}
            onChange={(entityType) => onChange(setMetricEntityType(doc, entityType, entityTypes))}
            error={errors['entityType']}
            testId="metric-entity-type"
          />
          <SelectInput
            label="Aggregation"
            value={doc.aggregation}
            options={AGGREGATION_OPTIONS}
            onChange={(aggregation) => onChange(setAggregation(doc, aggregation, type))}
            error={errors['aggregation']}
            testId="metric-aggregation"
          />
          {needsField(doc.aggregation) ? (
            <SelectInput
              label="Field"
              value={doc.field}
              options={fieldOptions}
              onChange={(field) => onChange(withOptional(doc, 'field', field))}
              hint={
                type
                  ? 'Only fields this aggregation accepts are listed.'
                  : 'Choose an entity type first.'
              }
              error={errors['field']}
              testId="metric-field"
            />
          ) : null}
        </div>
        <Filters
          filters={Array.isArray(doc.filters) ? doc.filters : []}
          refOptions={refOptions}
          errors={errors}
          onChange={(filters) =>
            onChange(withOptional(doc, 'filters', filters.length > 0 ? filters : undefined))
          }
        />
      </>
    );
  }

  return (
    <>
      <fieldset className={formStyles.fieldset}>
        <legend>Kind</legend>
        <div className={formStyles.row}>
          <label className={formStyles.check}>
            <input
              type="radio"
              name="metric-kind"
              checked={!formula}
              onChange={() => onChange(switchMetricKind(value, 'aggregate'))}
              data-testid="metric-kind-aggregate"
            />
            Aggregate over a field
          </label>
          <label className={formStyles.check}>
            <input
              type="radio"
              name="metric-kind"
              checked={formula}
              onChange={() => onChange(switchMetricKind(value, 'formula'))}
              data-testid="metric-kind-formula"
            />
            Formula over other metrics
          </label>
        </div>
      </fieldset>
      <div className={formStyles.row}>
        <TextInput
          label="Key"
          value={value.key}
          onChange={(key) => onChange({ ...value, key })}
          readOnly={mode === 'edit'}
          placeholder="lower_snake_case"
          hint={mode === 'edit' ? 'The key cannot be changed.' : undefined}
          error={errors['key']}
          testId="metric-key"
        />
        <TextInput
          label="Name"
          value={value.name}
          onChange={(name) => onChange({ ...value, name })}
          error={errors['name']}
          testId="metric-name"
        />
      </div>
      {formula ? (
        <FormulaInput
          value={(value as FormulaMetricDoc).formula}
          metrics={otherMetrics}
          error={errors['formula']}
          onChange={(text) => onChange({ ...(value as FormulaMetricDoc), formula: text })}
        />
      ) : (
        aggregateBody(value)
      )}
      <Format
        format={value.format}
        errors={errors}
        onChange={(format) => onChange(withOptional(value, 'format', format))}
      />
    </>
  );
}

/** The metric editor: the form above as the Form tab of a `DocumentEditor`. */
export function MetricEditor({
  mode,
  entityTypes,
  dimensions,
  metrics,
  ...editor
}: Omit<DocumentEditorProps<MetricDoc>, 'form'> &
  Pick<MetricFormProps, 'mode' | 'entityTypes' | 'dimensions' | 'metrics'>) {
  return (
    <DocumentEditor<MetricDoc>
      {...editor}
      form={(props) => (
        <MetricForm
          {...props}
          mode={mode}
          entityTypes={entityTypes}
          dimensions={dimensions}
          metrics={metrics}
        />
      )}
    />
  );
}
