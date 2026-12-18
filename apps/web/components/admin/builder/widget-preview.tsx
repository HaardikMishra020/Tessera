'use client';

import { useMemo } from 'react';
import type { Widget } from '@tessera/schemas';
import type { WidgetRegistry, WidgetTypeDefinition } from '@tessera/widgets';
import { useWidgetQueries, useWidgetQuery } from '@/components/portal/use-widget-query';
import styles from './builder.module.css';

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
}: {
  definition: WidgetTypeDefinition;
  options: unknown;
  widget: Widget;
}) {
  const result = useWidgetQuery(widget.query);
  const companions = useWidgetQueries(
    useMemo(
      () => (widget.query ? definition.companionQueries?.(widget.query, options) : undefined),
      [definition, options, widget.query],
    ),
  );
  const Component = definition.component;
  return (
    <Component
      options={options}
      data={result.data}
      loading={result.loading}
      error={result.error}
      query={widget.query}
      filters={[]}
      companions={companions}
    />
  );
}

/**
 * A widget on the builder canvas, drawn with the same component the portal renders (R4.9). Until
 * the widget has a query (when its type needs one) and options its schema accepts, it shows a
 * placeholder that says what is missing instead of an error card.
 */
export function WidgetPreview({ widget, registry }: { widget: Widget; registry: WidgetRegistry }) {
  if (!registry.has(widget.type)) {
    return (
      <Placeholder
        title={widget.type}
        message={`Unknown widget type "${widget.type}". Remove it or change its type.`}
      />
    );
  }
  const definition = registry.get(widget.type);
  if (definition.querySpec.query === 'required' && !widget.query) {
    return (
      <Placeholder
        title={definition.name}
        message="No query yet. Choose its metrics and dimensions in the inspector."
      />
    );
  }
  const parsed = definition.optionsSchema.safeParse(widget.options);
  if (!parsed.success) {
    const fields = [
      ...new Set(parsed.error.issues.map((i) => i.path.map(String).join('.') || 'options')),
    ];
    return (
      <Placeholder
        title={definition.name}
        message={`Set its options in the inspector (${fields.join(', ')}).`}
      />
    );
  }
  return <LiveWidget definition={definition} options={parsed.data} widget={widget} />;
}
