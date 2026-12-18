import { useEffect, useState, type CSSProperties } from 'react';
import type { DateRangePreset, FilterBarOptions, FilterControl } from '../../schemas/options';
import type { FilterValue, WidgetData, WidgetProps } from '../../types';
import { WidgetFrame } from '../frame';
import { PRESET_LABELS, presetRange, type DateRange } from './presets';

/**
 * Page-level filter controls (R1.34). The bar owns only the control state; every change is
 * reported through `onFilterChange` and the page renderer re-queries the other widgets. It never
 * fetches: choices for a select come from static `values` or from the dimension column of the
 * data the renderer passes in.
 */

type SelectControl = Extract<FilterControl, { type: 'select' }>;
type DateControl = Extract<FilterControl, { type: 'date_range' }>;

interface DateState {
  preset: DateRangePreset | null;
  /** Null while only one bound has been typed. */
  range: DateRange | null;
}

type ControlState = { type: 'select'; selected: string[] } | ({ type: 'date_range' } & DateState);

type FilterBarState = Record<string, ControlState | undefined>;

const EMPTY_DATE: DateState = { preset: null, range: null };

/**
 * The state the bar starts with: a value the page already holds for a control (restored from the
 * URL, for example) wins; otherwise a date control's default preset applies.
 */
function initialState(
  options: FilterBarOptions,
  now: Date,
  filters: readonly FilterValue[] = [],
): FilterBarState {
  const state: FilterBarState = {};
  for (const control of options.filters) {
    const given = filters.find((f) => f.dimension === control.dimension);
    if (control.type === 'select' && given?.type === 'in' && given.value.length > 0) {
      state[control.dimension] = { type: 'select', selected: [...given.value] };
    } else if (control.type === 'date_range' && given?.type === 'date_range') {
      state[control.dimension] = { type: 'date_range', preset: null, range: given.value };
    } else if (control.type === 'date_range' && control.defaultPreset) {
      state[control.dimension] = {
        type: 'date_range',
        preset: control.defaultPreset,
        range: presetRange(control.defaultPreset, now),
      };
    }
  }
  return state;
}

function selectedOf(state: FilterBarState, dimension: string): string[] {
  const current = state[dimension];
  return current?.type === 'select' ? current.selected : [];
}

function dateOf(state: FilterBarState, dimension: string): DateState {
  const current = state[dimension];
  return current?.type === 'date_range' ? current : EMPTY_DATE;
}

/** The filter values a bar state stands for; controls without a complete value are left out. */
export function toFilterValues(options: FilterBarOptions, state: FilterBarState): FilterValue[] {
  const values: FilterValue[] = [];
  for (const control of options.filters) {
    const current = state[control.dimension];
    if (current?.type === 'select' && current.selected.length > 0) {
      values.push({ dimension: control.dimension, type: 'in', value: current.selected });
    } else if (current?.type === 'date_range' && current.range) {
      values.push({ dimension: control.dimension, type: 'date_range', value: current.range });
    }
  }
  return values;
}

function choicesFor(control: SelectControl, data: WidgetData | null): string[] {
  if (control.values) return control.values;
  if (!data || !data.columns.some((c) => c.key === control.dimension)) return [];
  const distinct = new Set<string>();
  for (const row of data.rows) {
    const v = row[control.dimension];
    if (v !== null && v !== undefined && v !== '') distinct.add(String(v));
  }
  return [...distinct].sort((a, b) => a.localeCompare(b));
}

const labelStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  fontSize: 12,
};
const controlStyle: CSSProperties = { fontSize: 13, padding: '4px 6px', minWidth: 140 };

export function FilterBar({
  options,
  data,
  loading,
  error,
  filters,
  onFilterChange,
}: WidgetProps<FilterBarOptions>) {
  const [now] = useState(() => new Date());
  const [state, setState] = useState<FilterBarState>(() => initialState(options, now, filters));
  /** Bumped on clear so the date inputs drop their typed text with the state. */
  const [generation, setGeneration] = useState(0);

  // A default preset is a filter from the first render, so the page learns about it once on
  // mount. Values the page passed in are already known to it and are not reported back.
  useEffect(() => {
    const known = new Set((filters ?? []).map((f) => f.dimension));
    const initial = toFilterValues(options, state);
    if (initial.some((f) => !known.has(f.dimension))) onFilterChange?.(initial);
    // Mount only: later changes are reported by `commit`.
  }, []);

  const commit = (next: FilterBarState) => {
    setState(next);
    onFilterChange?.(toFilterValues(options, next));
  };
  const clear = () => {
    setGeneration((g) => g + 1);
    commit({});
  };
  const update = (dimension: string, value: ControlState | undefined) =>
    commit({ ...state, [dimension]: value });

  const hasValue = toFilterValues(options, state).length > 0;

  return (
    <WidgetFrame loading={loading} error={error} data={data} renderWhenEmpty>
      <form
        className="tessera-filter-bar"
        onSubmit={(e) => e.preventDefault()}
        style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-end' }}
      >
        {options.filters.map((control) =>
          control.type === 'select' ? (
            <SelectFilter
              key={control.dimension}
              control={control}
              choices={choicesFor(control, data)}
              selected={selectedOf(state, control.dimension)}
              onChange={(selected) =>
                update(
                  control.dimension,
                  selected.length > 0 ? { type: 'select', selected } : undefined,
                )
              }
            />
          ) : (
            <DateRangeFilter
              key={`${control.dimension}:${generation}`}
              control={control}
              state={dateOf(state, control.dimension)}
              now={now}
              onChange={(value) =>
                update(control.dimension, value ? { type: 'date_range', ...value } : undefined)
              }
            />
          ),
        )}
        <button type="button" onClick={clear} disabled={!hasValue} style={{ fontSize: 13 }}>
          Clear
        </button>
      </form>
    </WidgetFrame>
  );
}

interface SelectFilterProps {
  control: SelectControl;
  choices: readonly string[];
  selected: string[];
  onChange: (selected: string[]) => void;
}

function SelectFilter({ control, choices, selected, onChange }: SelectFilterProps) {
  return (
    <label style={labelStyle}>
      {control.label}
      <select
        multiple={control.multiple}
        value={control.multiple ? selected : (selected[0] ?? '')}
        onChange={(e) =>
          onChange(
            Array.from(e.currentTarget.selectedOptions, (o) => o.value).filter((v) => v !== ''),
          )
        }
        style={controlStyle}
      >
        {control.multiple ? null : <option value="">All</option>}
        {choices.map((choice) => (
          <option key={choice} value={choice}>
            {choice}
          </option>
        ))}
      </select>
    </label>
  );
}

interface DateRangeFilterProps {
  control: DateControl;
  state: DateState;
  now: Date;
  onChange: (value: DateState | undefined) => void;
}

function DateRangeFilter({ control, state, now, onChange }: DateRangeFilterProps) {
  const [draft, setDraft] = useState<DateRange>({
    from: state.range?.from ?? '',
    to: state.range?.to ?? '',
  });

  const setBound = (bound: keyof DateRange, value: string) => {
    const next = { ...draft, [bound]: value };
    setDraft(next);
    if (next.from === '' && next.to === '') onChange(undefined);
    else if (next.from !== '' && next.to !== '') onChange({ preset: null, range: next });
    else onChange({ preset: null, range: null });
  };

  const choosePreset = (preset: DateRangePreset) => {
    const range = presetRange(preset, now);
    setDraft(range);
    onChange({ preset, range });
  };

  return (
    <fieldset
      style={{ display: 'flex', gap: 8, alignItems: 'flex-end', border: 0, padding: 0, margin: 0 }}
    >
      <legend style={{ fontSize: 12, padding: 0, marginBottom: 4 }}>{control.label}</legend>
      <label style={labelStyle}>
        From
        <input
          type="date"
          value={draft.from}
          onChange={(e) => setBound('from', e.currentTarget.value)}
          style={controlStyle}
        />
      </label>
      <label style={labelStyle}>
        To
        <input
          type="date"
          value={draft.to}
          onChange={(e) => setBound('to', e.currentTarget.value)}
          style={controlStyle}
        />
      </label>
      <div role="group" aria-label={`${control.label} presets`} style={{ display: 'flex', gap: 4 }}>
        {control.presets.map((preset) => (
          <button
            key={preset}
            type="button"
            aria-pressed={state.preset === preset}
            onClick={() => choosePreset(preset)}
            style={{ fontSize: 12, fontWeight: state.preset === preset ? 600 : 400 }}
          >
            {PRESET_LABELS[preset]}
          </button>
        ))}
      </div>
    </fieldset>
  );
}
