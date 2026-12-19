import type { CSSProperties } from 'react';
import { CORE_WIDGET_TYPES } from './core-widgets';
import type { WidgetTypeDefinition } from './types';

/**
 * Renders every example of every widget type: the storybook-style gallery (R1.33). The web app
 * mounts it on a development route; tests mount it to smoke-test every example at once.
 */
export interface WidgetGalleryProps {
  widgetTypes?: readonly WidgetTypeDefinition[];
  /** Fixed example size so charts have a box to fill. */
  width?: number;
  height?: number;
}

const gridStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(360px, 1fr))',
  gap: 16,
};

export function WidgetGallery({
  widgetTypes = CORE_WIDGET_TYPES,
  width = 420,
  height = 280,
}: WidgetGalleryProps) {
  return (
    <div className="tessera-gallery" style={{ display: 'grid', gap: 32 }}>
      {widgetTypes.map((type) => (
        <section key={type.key} className="tessera-gallery__type" aria-label={type.name}>
          <h2 style={{ margin: '0 0 4px', fontSize: 18 }}>{type.name}</h2>
          {type.description ? (
            <p
              style={{
                margin: '0 0 12px',
                fontSize: 13,
                color: 'var(--tessera-text-muted, #a6a6a6)',
              }}
            >
              {type.description}
            </p>
          ) : null}
          <div style={gridStyle}>
            {type.examples.map((example) => (
              <figure key={example.name} style={{ margin: 0 }}>
                <div style={{ width, height }}>
                  <type.component
                    options={example.options}
                    data={example.data}
                    loading={example.loading ?? false}
                    error={example.error ?? null}
                    query={example.query}
                    companions={example.companions}
                  />
                </div>
                <figcaption style={{ fontSize: 12, marginTop: 4 }}>{example.name}</figcaption>
              </figure>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
