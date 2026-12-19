import type { CSSProperties, ReactNode } from 'react';
import type { WidgetData } from '../types';

/**
 * Shared chrome for every core widget: title, loading, error and empty states, and the result's
 * warnings (amounts left out for want of a rate, R2.23) under the body. Class names carry
 * the `tessera-widget` prefix so the portal stylesheet can restyle them; the inline styles keep a
 * widget readable without one.
 */
export interface WidgetFrameProps {
  title?: string | undefined;
  loading: boolean;
  error: string | null;
  data: WidgetData | null;
  /** When true an empty result renders `children` instead of the empty state. */
  renderWhenEmpty?: boolean;
  children: ReactNode;
}

const frameStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  height: '100%',
  minHeight: 0,
  boxSizing: 'border-box',
  padding: '12px 16px',
  border: '1px solid var(--tessera-border, #2e2e2e)',
  borderRadius: 'var(--tessera-radius, 4px)',
  background: 'var(--tessera-surface, #1a1a1a)',
  fontFamily: 'var(--tessera-font, system-ui, sans-serif)',
  color: 'var(--tessera-text, #ededed)',
};

const titleStyle: CSSProperties = {
  margin: '0 0 8px',
  fontSize: 14,
  fontWeight: 600,
  lineHeight: '20px',
};

const stateStyle: CSSProperties = {
  flex: 1,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  fontSize: 13,
  color: 'var(--tessera-text-muted, #a6a6a6)',
};

const warningStyle: CSSProperties = {
  margin: '8px 0 0',
  fontSize: 12,
  lineHeight: '16px',
  color: 'var(--tessera-warning-text, #f5b544)',
};

export function WidgetFrame({
  title,
  loading,
  error,
  data,
  renderWhenEmpty = false,
  children,
}: WidgetFrameProps) {
  let body: ReactNode;
  if (error) {
    body = (
      <div
        className="tessera-widget__error"
        role="alert"
        style={{ ...stateStyle, color: 'var(--tessera-danger, #ff8a7a)' }}
      >
        {error}
      </div>
    );
  } else if (loading && !data) {
    body = (
      <div className="tessera-widget__loading" aria-busy="true" style={stateStyle}>
        Loading…
      </div>
    );
  } else if (!renderWhenEmpty && (!data || data.rows.length === 0)) {
    body = (
      <div className="tessera-widget__empty" style={stateStyle}>
        No data for the current filters
      </div>
    );
  } else {
    body = children;
  }

  return (
    <section className="tessera-widget" style={frameStyle} aria-busy={loading || undefined}>
      {title ? (
        <h3 className="tessera-widget__title" style={titleStyle}>
          {title}
        </h3>
      ) : null}
      {body}
      {!error && data?.warnings && data.warnings.length > 0 ? (
        <p className="tessera-widget__warning" role="note" style={warningStyle}>
          {data.warnings.map((w) => w.message).join(' ')}
        </p>
      ) : null}
    </section>
  );
}

/**
 * Categorical colours for chart series, in order (Spec 10, R10.20): the `--tessera-series-*` tokens,
 * so a chart follows the theme, with the dark theme's values as fallbacks for a page without the
 * stylesheet. Recharts passes them to SVG `fill` and `stroke`, which accept `var(...)`.
 */
export const CHART_COLOURS = [
  'var(--tessera-series-1, #f5b544)',
  'var(--tessera-series-2, #6cb6ff)',
  'var(--tessera-series-3, #6ee7a0)',
  'var(--tessera-series-4, #ff8a7a)',
  'var(--tessera-series-5, #c4a1ff)',
  'var(--tessera-series-6, #5eead4)',
  'var(--tessera-series-7, #f0abfc)',
  'var(--tessera-series-8, #bfbfbf)',
] as const;

export function seriesColour(index: number): string {
  return CHART_COLOURS[index % CHART_COLOURS.length] ?? CHART_COLOURS[0];
}

/** Grid lines behind a chart's plot area. */
export const CHART_GRID_COLOUR = 'var(--tessera-border, #2e2e2e)';

/** Axis lines, tick marks and tick labels, from the tokens in both themes (R10.20). */
export const CHART_AXIS_PROPS = {
  stroke: 'var(--tessera-border-strong, #707070)',
  tick: { fill: 'var(--tessera-text-muted, #a6a6a6)' },
  fontSize: 12,
} as const;

/** The hover tooltip: a raised surface with the theme's text and border. */
export const CHART_TOOLTIP_PROPS = {
  contentStyle: {
    background: 'var(--tessera-surface-raised, #222222)',
    border: '1px solid var(--tessera-border, #2e2e2e)',
    borderRadius: 'var(--tessera-radius-small, 3px)',
    color: 'var(--tessera-text, #ededed)',
  },
  labelStyle: { color: 'var(--tessera-text, #ededed)' },
} as const;

/** The hover highlight: a soft band behind a bar, a line across a line chart. */
export const CHART_CURSOR_FILL = 'var(--tessera-accent-soft, rgba(245, 181, 68, 0.13))';
export const CHART_CURSOR_STROKE = 'var(--tessera-border-strong, #707070)';

/** The legend's labels; each swatch keeps its series colour. */
export const CHART_LEGEND_STYLE: CSSProperties = {
  color: 'var(--tessera-text-muted, #a6a6a6)',
  fontSize: 12,
};
