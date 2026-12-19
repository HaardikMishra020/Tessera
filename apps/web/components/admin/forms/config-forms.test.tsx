// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EntityTypeDoc } from '@/lib/admin/entity-type-form';
import type { DimensionDoc, MetricDoc, PickerEntityType } from '@/lib/admin/metric-form';
import { DimensionForm } from './dimension-form';
import { EntityTypeForm } from './entity-type-form';
import { MetricEditor, MetricForm } from './metric-form';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const types: PickerEntityType[] = [
  {
    key: 'thing',
    name: 'Thing',
    fields: [
      { key: 'ref', name: 'Ref', type: 'text' },
      { key: 'on', name: 'On', type: 'date' },
      { key: 'cost', name: 'Cost', type: 'money' },
      { key: 'units', name: 'Units', type: 'integer' },
      { key: 'status', name: 'Status', type: 'category' },
    ],
  },
];

/** Renders a form over local state and exposes the latest document. */
function harness<T>(
  initial: T,
  renderForm: (value: T, onChange: (next: T) => void) => React.ReactNode,
) {
  const latest: { value: T } = { value: initial };
  function Harness() {
    const [value, setValue] = useState(initial);
    latest.value = value;
    return <>{renderForm(value, setValue)}</>;
  }
  render(<Harness />);
  return latest;
}

function selectOptions(testId: string): string[] {
  return Array.from((screen.getByTestId(testId) as HTMLSelectElement).options)
    .map((o) => o.value)
    .filter(Boolean);
}

describe('EntityTypeForm', () => {
  const initial: EntityTypeDoc = {
    key: 'thing',
    name: 'Thing',
    fields: [{ key: 'ref', name: 'Ref', type: 'text', required: true }],
    naturalKey: ['ref'],
  };

  function renderEntityType() {
    return harness(initial, (value, onChange) => (
      <EntityTypeForm
        value={value}
        onChange={onChange}
        errors={{ 'fields.0.referenceTo': 'reference fields need referenceTo' }}
        mode="create"
        entityTypes={[
          { key: 'thing', name: 'Thing' },
          { key: 'party', name: 'Party' },
        ]}
      />
    ));
  }

  it('shows only the selected type’s own inputs and drops the old type’s options', () => {
    const latest = renderEntityType();
    expect(screen.queryByTestId('entity-type-field-0-currency')).toBeNull();

    fireEvent.change(screen.getByTestId('entity-type-field-0-type'), {
      target: { value: 'money' },
    });
    fireEvent.change(screen.getByTestId('entity-type-field-0-currency'), {
      target: { value: 'gbp' },
    });
    expect(latest.value.fields[0]).toMatchObject({ type: 'money', currency: 'GBP' });
    expect(screen.queryByTestId('entity-type-field-0-unit')).toBeNull();

    fireEvent.change(screen.getByTestId('entity-type-field-0-type'), {
      target: { value: 'quantity' },
    });
    expect(screen.queryByTestId('entity-type-field-0-currency')).toBeNull();
    expect(screen.getByTestId('entity-type-field-0-unit')).toBeTruthy();
    expect(latest.value.fields[0]).not.toHaveProperty('currency');
  });

  it('offers the other entity types for a reference and shows its error beside the input', () => {
    const latest = renderEntityType();
    fireEvent.change(screen.getByTestId('entity-type-field-0-type'), {
      target: { value: 'reference' },
    });
    expect(selectOptions('entity-type-field-0-reference')).toEqual(['party']);
    expect(screen.getByTestId('entity-type-field-0-reference-error').textContent).toBe(
      'reference fields need referenceTo',
    );
    fireEvent.change(screen.getByTestId('entity-type-field-0-reference'), {
      target: { value: 'party' },
    });
    expect(latest.value.fields[0]).toMatchObject({ type: 'reference', referenceTo: 'party' });
  });

  it('keeps typed separators in category values and parses synonyms', () => {
    const latest = renderEntityType();
    fireEvent.change(screen.getByTestId('entity-type-field-0-type'), {
      target: { value: 'category' },
    });
    const values = screen.getByTestId('entity-type-field-0-values') as HTMLTextAreaElement;
    fireEvent.change(values, { target: { value: 'pass,' } });
    expect(values.value).toBe('pass,');
    fireEvent.change(values, { target: { value: 'pass, fail' } });
    fireEvent.change(screen.getByTestId('entity-type-field-0-synonyms'), {
      target: { value: 'ok = pass' },
    });
    expect(latest.value.fields[0]?.options).toEqual({
      values: ['pass', 'fail'],
      synonyms: { ok: 'pass' },
    });
  });

  it('lists only date and timestamp fields as time field and field keys as natural key', () => {
    const latest = renderEntityType();
    fireEvent.click(screen.getByTestId('entity-type-field-add'));
    fireEvent.change(screen.getByTestId('entity-type-field-1-type'), { target: { value: 'date' } });
    expect(selectOptions('entity-type-time-field')).toEqual(['field_2']);
    fireEvent.click(screen.getByTestId('entity-type-natural-key-field_2'));
    expect(latest.value.naturalKey).toEqual(['ref', 'field_2']);
  });
});

describe('DimensionForm', () => {
  it('lists the chosen type’s fields and suggests the key', () => {
    const latest = harness<DimensionDoc>(
      { key: '', name: '', entityType: '', field: '' },
      (value, onChange) => (
        <DimensionForm
          value={value}
          onChange={onChange}
          errors={{}}
          mode="create"
          entityTypes={types}
        />
      ),
    );
    fireEvent.change(screen.getByTestId('dimension-entity-type'), { target: { value: 'thing' } });
    expect(selectOptions('dimension-field')).toEqual(['ref', 'on', 'cost', 'units', 'status']);
    fireEvent.change(screen.getByTestId('dimension-field'), { target: { value: 'status' } });
    expect(latest.value).toEqual({
      key: 'thing.status',
      name: 'Status',
      entityType: 'thing',
      field: 'status',
    });
  });
});

describe('MetricForm', () => {
  function renderMetric(initial: MetricDoc, errors: Record<string, string> = {}) {
    return harness<MetricDoc>(initial, (value, onChange) => (
      <MetricForm
        value={value}
        onChange={onChange}
        errors={errors}
        mode="create"
        entityTypes={types}
        dimensions={[{ key: 'thing.status', name: 'Status' }]}
        metrics={[
          { key: 'cost_total', name: 'Cost total' },
          { key: 'record_count', name: 'Records' },
        ]}
      />
    ));
  }

  it('offers only the fields the aggregation accepts and hides the field for count', () => {
    renderMetric({ key: 'm', name: 'M', entityType: 'thing', aggregation: 'count' });
    expect(screen.queryByTestId('metric-field')).toBeNull();
    fireEvent.change(screen.getByTestId('metric-aggregation'), { target: { value: 'sum' } });
    expect(selectOptions('metric-field')).toEqual(['cost', 'units']);
    fireEvent.change(screen.getByTestId('metric-aggregation'), { target: { value: 'max' } });
    expect(selectOptions('metric-field')).toEqual(['on', 'cost', 'units']);
  });

  it('shows the value input that fits the filter operator', () => {
    const latest = renderMetric({ key: 'm', name: 'M', entityType: 'thing', aggregation: 'count' });
    fireEvent.click(screen.getByTestId('metric-filter-add'));
    fireEvent.change(screen.getByTestId('metric-filter-0-ref'), {
      target: { value: 'thing.status' },
    });
    expect(screen.getByTestId('metric-filter-0-value')).toBeTruthy();
    fireEvent.change(screen.getByTestId('metric-filter-0-op'), { target: { value: 'in' } });
    fireEvent.change(screen.getByTestId('metric-filter-0-values'), {
      target: { value: 'pass, 2' },
    });
    expect(latest.value).toMatchObject({
      filters: [{ ref: 'thing.status', op: 'in', value: ['pass', 2] }],
    });
    fireEvent.change(screen.getByTestId('metric-filter-0-op'), { target: { value: 'between' } });
    expect(screen.getByTestId('metric-filter-0-from')).toBeTruthy();
    expect(screen.getByTestId('metric-filter-0-to')).toBeTruthy();
    fireEvent.change(screen.getByTestId('metric-filter-0-op'), { target: { value: 'is_null' } });
    expect(screen.queryByTestId('metric-filter-0-value')).toBeNull();
    expect(screen.queryByTestId('metric-filter-0-from')).toBeNull();
  });

  it('inserts a picked metric key at the cursor of the formula', () => {
    const latest = renderMetric({ key: 'm', name: 'M', formula: ' / record_count' });
    const box = screen.getByTestId('metric-formula') as HTMLTextAreaElement;
    box.setSelectionRange(0, 0);
    fireEvent.select(box);
    fireEvent.change(screen.getByTestId('metric-formula-insert'), {
      target: { value: 'cost_total' },
    });
    expect(latest.value).toMatchObject({ formula: 'cost_total / record_count' });
  });

  it('shows a refused save’s field message beside the field input', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              error: 'validation',
              message: 'Invalid metric',
              details: { issues: [{ path: 'field', message: 'sum needs a field' }] },
            }),
            { status: 400, headers: { 'content-type': 'application/json' } },
          ),
      ),
    );
    render(
      <MetricEditor
        mode="create"
        entityTypes={types}
        dimensions={[]}
        metrics={[]}
        initialValue={{ key: 'm', name: 'M', entityType: 'thing', aggregation: 'sum' }}
        method="PUT"
        path="/semantic/definitions/metrics/{key}"
        testId="definition-editor"
      />,
    );
    fireEvent.submit(screen.getByTestId('definition-editor'));
    expect((await screen.findByTestId('metric-field-error')).textContent).toBe('sum needs a field');
  });
});
