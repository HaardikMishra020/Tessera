'use client';

import { pageSchema } from '@tessera/schemas';
import builder from '@/components/admin/builder/builder.module.css';
import { WidgetPreview } from '@/components/admin/builder/widget-preview';
import { portalWidgetRegistry } from '@/components/portal/widget-registry';
import { GRID_COLUMNS } from '@/lib/admin/builder';
import { unpreviewableReferences, type PendingReferences } from '@/lib/admin/assistant';
import { gridPlacement, gridRowCount } from '@/lib/portal/grid';
import styles from './assistant.module.css';

export interface ProposedPagePreviewProps {
  /** The proposed page document; previewed only when it passes `pageSchema`. */
  document: unknown;
  /** Metric and dimension keys, and entity type prefixes, the proposal has yet to create. */
  pending: PendingReferences;
  testId: string;
}

/**
 * A proposed page drawn read-only on the builder's 12-column grid with the builder's own widget
 * preview (Spec 04, R4.9), so every widget runs its live semantic query as it would in the portal
 * (R6.14). A widget that names a metric, dimension or entity type the proposal would create shows
 * a placeholder instead: those do not exist until the proposal is approved.
 */
export function ProposedPagePreview({ document, pending, testId }: ProposedPagePreviewProps) {
  const parsed = pageSchema.safeParse(document);
  if (!parsed.success) {
    return (
      <p className={styles.muted} data-testid={`${testId}-unavailable`}>
        The page does not pass the page schema yet, so it cannot be previewed. Fix the issues listed
        above.
      </p>
    );
  }
  const page = parsed.data;
  const registry = portalWidgetRegistry();
  const rows = Math.max(4, gridRowCount(page.widgets));
  return (
    <figure className={styles.preview} data-testid={testId}>
      <figcaption>
        Preview of <strong>{page.title}</strong> with live data, read-only. Edit it in the builder
        after approval.
      </figcaption>
      <div
        className={builder.canvas}
        style={{
          gridTemplateColumns: `repeat(${GRID_COLUMNS}, minmax(0, 1fr))`,
          gridTemplateRows: `repeat(${rows}, var(--tessera-row))`,
        }}
      >
        {page.widgets.map((widget, index) => {
          const missing = unpreviewableReferences(widget, pending);
          const name = registry.has(widget.type) ? registry.get(widget.type).name : widget.type;
          return (
            <div
              key={index}
              className={builder.cell}
              style={gridPlacement(widget)}
              data-testid={`${testId}-widget-${index}`}
              data-widget-type={widget.type}
              data-previewable={missing.length === 0 ? 'true' : 'false'}
              role="group"
              aria-label={`${name}, widget ${index + 1}`}
            >
              <div className={styles.cellTitle}>{name}</div>
              <div className={builder.cellBody} inert>
                {missing.length === 0 ? (
                  <WidgetPreview widget={widget} registry={registry} />
                ) : (
                  <div className={builder.placeholder} data-widget-state="pending">
                    <strong>{name}</strong>
                    <span>
                      Previewed after approval: it uses {missing.join(', ')}, which this proposal
                      creates.
                    </span>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </figure>
  );
}
