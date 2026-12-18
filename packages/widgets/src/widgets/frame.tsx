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
  border: '1px solid var(--tessera-border, #e2e5ea)',
  borderRadius: 8,
  background: 'var(--tessera-surface, #fff)',
  fontFamily: 'var(--tessera-font, system-ui, sans-serif)',
  color: 'var(--tessera-text, #1d2430)',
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
  color: 'var(--tessera-text-muted, #5b6472)',
};

const warningStyle: CSSProperties = {
  margin: '8px 0 0',
  fontSize: 12,
  lineHeight: '16px',
  color: 'var(--tessera-warning, #8a5300)',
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
        style={{ ...stateStyle, color: '#b42318' }}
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

/** Categorical colours for chart series, in order. Brand-neutral; the portal theme can override. */
export const CHART_COLOURS = [
  '#3056d3',
  '#e07b39',
  '#2a9d8f',
  '#8e44ad',
  '#c0392b',
  '#7f8c8d',
  '#f1c40f',
  '#16a085',
] as const;

export function seriesColour(index: number): string {
  return CHART_COLOURS[index % CHART_COLOURS.length] ?? CHART_COLOURS[0];
}
