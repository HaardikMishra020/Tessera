'use client';

import { useMemo } from 'react';
import type { Widget } from '@tessera/schemas';
import type { FilterValue, WidgetRegistry, WidgetTypeDefinition } from '@tessera/widgets';
import { mergeFilters } from '@/lib/portal/filters';
import { gridPlacement } from '@/lib/portal/grid';
import { useWidgetQueries, useWidgetQuery } from './use-widget-query';
import { useHiddenWidgetTypes } from './widget-availability';

export interface WidgetSlotProps {
  widget: Widget;
  index: number;
  registry: WidgetRegistry;
  /** The page's current filter values, merged into this widget's query. */
  filters: readonly FilterValue[];
  /** Called by filter widgets with the dimensions they control and the values they emit. */
  onFilterChange: (controlled: string[], emitted: FilterValue[]) => void;
}

/** A widget that cannot render: the type is unknown or the options do not fit its schema. */
export function WidgetErrorCard({
  title,
  message,
  placement,
}: {
  title: string;
  message: string;
  placement: ReturnType<typeof gridPlacement>;
}) {
  return (
    <section
      className="tessera-widget tessera-widget--invalid"
      role="alert"
      style={placement}
      data-widget-state="invalid"
    >
      <h3 className="tessera-widget__title">{title}</h3>
      <p className="tessera-widget__message">{message}</p>
    </section>
  );
}

/**
 * A widget whose type belongs to a module the tenant has not enabled (Spec 06, R6.4). Neutral, not
 * an error: the page is fine, the module is switched off. Its query is never run.
 */
export function WidgetUnavailableCard({
  placement,
}: {
  placement: ReturnType<typeof gridPlacement>;
}) {
  return (
    <section
      className="tessera-widget tessera-widget--unavailable"
      style={placement}
      data-widget-state="unavailable"
    >
      <p className="tessera-widget__message">This widget is not available.</p>
    </section>
  );
}

interface Resolved {
  definition: WidgetTypeDefinition;
  options: unknown;
  controlled: string[];
}

function resolve(
  widget: Widget,
  registry: WidgetRegistry,
  hidden: ReadonlySet<string>,
): Resolved | { error: string } | { unavailable: true } {
  if (hidden.has(widget.type)) return { unavailable: true };
  if (!registry.has(widget.type)) return { error: `Unknown widget type "${widget.type}"` };
  const definition = registry.get(widget.type);
  const parsed = definition.optionsSchema.safeParse(widget.options);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.map(String).join('.') || 'options'}: ${i.message}`)
      .join('; ');
    return { error: `Options do not fit "${widget.type}": ${issues}` };
  }
  return {
    definition,
    options: parsed.data,
    controlled: definition.filterDimensions?.(parsed.data) ?? [],
  };
}

/**
 * One cell of the page grid: looks the widget type up, parses its options with the type's
 * schema, runs its semantic query with the page filters merged in and hands the result to the
 * component through the widget props. A filter source's own query (choices for its controls) is
 * run without the page filters, so a selection never narrows its own choices.
 */
export function WidgetSlot({ widget, index, registry, filters, onFilterChange }: WidgetSlotProps) {
  const hidden = useHiddenWidgetTypes();
  const resolved = useMemo(() => resolve(widget, registry, hidden), [widget, registry, hidden]);
  const isFilterSource = 'definition' in resolved && resolved.controlled.length > 0;
  const query = useMemo(() => {
    if (!widget.query || !('definition' in resolved)) return undefined;
    return isFilterSource ? widget.query : mergeFilters(widget.query, filters);
  }, [widget.query, resolved, isFilterSource, filters]);
  const result = useWidgetQuery(query);
  const companions = useWidgetQueries(
    useMemo(() => {
      if (!query || !('definition' in resolved)) return undefined;
      return resolved.definition.companionQueries?.(query, resolved.options);
    }, [query, resolved]),
  );
  const placement = gridPlacement(widget);

  if ('unavailable' in resolved) return <WidgetUnavailableCard placement={placement} />;
  if ('error' in resolved) {
    return (
      <WidgetErrorCard
        title={`Widget ${index + 1}`}
        message={resolved.error}
        placement={placement}
      />
    );
  }

  const Component = resolved.definition.component;
  return (
    <div
      className="tessera-page__cell"
      style={placement}
      data-widget-type={widget.type}
      data-widget-index={index}
      data-widget-state={result.error ? 'error' : result.loading ? 'loading' : 'ready'}
    >
      <Component
        options={resolved.options}
        data={result.data}
        loading={result.loading}
        error={result.error}
        query={query}
        filters={filters}
        companions={companions}
        onFilterChange={
          isFilterSource ? (emitted) => onFilterChange(resolved.controlled, emitted) : undefined
        }
      />
    </div>
  );
}
