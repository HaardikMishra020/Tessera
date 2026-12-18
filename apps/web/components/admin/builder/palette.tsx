'use client';

import type { WidgetTypeDefinition } from '@tessera/widgets';
import styles from './builder.module.css';

export interface PaletteProps {
  types: readonly WidgetTypeDefinition[];
  onAdd: (type: WidgetTypeDefinition) => void;
}

/**
 * The widget types the tenant may use (R4.2), with the name and description from the registry.
 * Choosing one adds it to the canvas at the first free spot with the type's default size. The
 * builder passes the core and module types minus those of modules the tenant has not enabled
 * (Spec 06, R6.2).
 */
export function Palette({ types, onAdd }: PaletteProps) {
  return (
    <section className={styles.panel} aria-labelledby="builder-palette-heading">
      <h2 id="builder-palette-heading">Add a widget</h2>
      <ul className={styles.paletteList} data-testid="builder-palette">
        {types.map((type) => (
          <li key={type.key}>
            <button
              type="button"
              className={styles.paletteItem}
              data-testid={`builder-palette-${type.key}`}
              onClick={() => onAdd(type)}
            >
              <strong>{type.name}</strong>
              {type.description ? (
                <span className={styles.paletteDescription}>{type.description}</span>
              ) : null}
            </button>
          </li>
        ))}
      </ul>
      <p className={styles.hint}>
        Drag a widget to move it and its corner to resize it. With a widget&apos;s handle focused,
        arrow keys move it and shift and arrow keys resize it.
      </p>
    </section>
  );
}
