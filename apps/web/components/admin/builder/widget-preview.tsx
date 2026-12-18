'use client';

import { useEffect, useMemo, useRef } from 'react';
import type { Widget } from '@tessera/schemas';
import type { FilterValue, WidgetRegistry, WidgetTypeDefinition } from '@tessera/widgets';
import { useWidgetQueries, useWidgetQuery } from '@/components/portal/use-widget-query';
import { mergeFilters } from '@/lib/portal/filters';
import styles from './builder.module.css';

/** What a live widget's query last returned, for the inspector (R4.6 refusals, R2.23 warnings). */
export interface PreviewState {
  error: string | null;
  warnings: string[];
}

export type PreviewStateListener = (state: PreviewState | null) => void;

const NO_FILTERS: readonly FilterValue[] = [];

/** What a canvas cell shows when the widget cannot render data yet. */
function Placeholder({ title, message }: { title: string; message: string }) {
  return (
    <div className={styles.placeholder} data-widget-state="placeholder">
      <strong>{title}</strong>
      <span>{message}</span>
    </div>
  );
}

function LiveWidget({
  definition,
  options,
  widget,
  filters,
  onState,
}: {
  definition: WidgetTypeDefinition;
  options: unknown;
  widget: Widget;
  filters: readonly FilterValue[];
  onState: PreviewStateListener | undefined;
}) {
  // As the portal's WidgetSlot does: page filters merge into every query except a filter
  // source's own, so a selection never narrows its own choices.
  const isFilterSource = (definition.filterDimensions?.(options) ?? []).length > 0;
  const query = useMemo(() => {
    if (!widget.query) return undefined;
    return isFilterSource ? widget.query : mergeFilters(widget.query, filters);
  }, [widget.query, isFilterSource, filters]);
  const result = useWidgetQuery(query);
  // Companion queries (for example a comparison period) run on the same filtered query.
  const companions = useWidgetQueries(
    useMemo(
      () => (query ? definition.companionQueries?.(query, options) : undefined),
      [definition, options, query],
    ),
  );
  const warningText = (result.data?.warnings ?? []).map((w) => w.message).join('\n');
  const listener = useRef(onState);
  useEffect(() => {
    listener.current = onState;
  });
  // The listener is a fresh closure on every render; only a new result is news.
  useEffect(() => {
    if (result.loading) return;
    listener.current?.({
      error: result.error,
      warnings: warningText ? warningText.split('\n') : [],
    });
  }, [result.loading, result.error, warningText]);
  const Component = definition.component;
  return (
    <Component
      options={options}
      data={result.data}
      loading={result.loading}
      error={result.error}
      query={query}
      filters={filters}
      companions={companions}
    />
  );
}

/**
 * A widget on the builder canvas, drawn with the same component the portal renders (R4.9). Until
 * the widget has a query (when its type needs one) and options its schema accepts, it shows a
 * placeholder that says what is missing instead of an error card.
 */
export function WidgetPreview({
  widget,
  registry,
  filters = NO_FILTERS,
  onState,
}: {
  widget: Widget;
  registry: WidgetRegistry;
  /** The page filter values of the live preview, merged into the query as the portal does. */
  filters?: readonly FilterValue[] | undefined;
  /** Told what the query returned, or null while the widget shows a placeholder. */
  onState?: PreviewStateListener | undefined;
}) {
  const status = previewStatus(widget, registry);
  const live = status.kind === 'live';
  const listener = useRef(onState);
  useEffect(() => {
    listener.current = onState;
  });
  useEffect(() => {
    if (!live) listener.current?.(null);
  }, [live]);
  if (status.kind === 'live')
    return (
      <LiveWidget
        definition={status.definition}
        options={status.options}
        widget={widget}
        filters={filters}
        onState={onState}
      />
    );
  return <Placeholder title={status.title} message={status.message} />;
}

type Status =
  | { kind: 'live'; definition: WidgetTypeDefinition; options: unknown }
  | { kind: 'placeholder'; title: string; message: string };

function previewStatus(widget: Widget, registry: WidgetRegistry): Status {
  if (!registry.has(widget.type)) {
    return {
      kind: 'placeholder',
      title: widget.type,
      message: `Unknown widget type "${widget.type}". Remove it or change its type.`,
    };
  }
  const definition = registry.get(widget.type);
  if (definition.querySpec.query === 'required' && !widget.query) {
    return {
      kind: 'placeholder',
      title: definition.name,
      message: 'No query yet. Choose its metrics and dimensions in the inspector.',
    };
  }
  const parsed = definition.optionsSchema.safeParse(widget.options);
  if (!parsed.success) {
    const fields = [
      ...new Set(parsed.error.issues.map((i) => i.path.map(String).join('.') || 'options')),
    ];
    return {
      kind: 'placeholder',
      title: definition.name,
      message: `Set its options in the inspector (${fields.join(', ')}).`,
    };
  }
  return { kind: 'live', definition, options: parsed.data };
}
