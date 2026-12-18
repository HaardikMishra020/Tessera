/**
 * Types shared by the builder and its panels, kept apart from the components so the inspector and
 * page settings do not import the builder that mounts them.
 */
import type { Page, Widget } from '@tessera/schemas';
import type { WidgetTypeDefinition } from '@tessera/widgets';
import type { SemanticCatalog } from '@/lib/admin/semantic-catalog';
import type { PreviewState } from './widget-preview';

/** The tenant's semantic catalog as the builder holds it while it loads. */
export type CatalogState =
  | { status: 'loading' }
  | { status: 'ready'; catalog: SemanticCatalog }
  | { status: 'error'; message: string };

/**
 * What the inspector column receives for the selected widget (R4.4). The default is
 * `Inspector` (title, query builder, options form, remove); every change goes through these
 * callbacks so it lands in the undo history.
 */
export interface InspectorProps {
  document: Page;
  selectedIndex: number;
  widget: Widget;
  /** The registry definition, or null when the widget names an unregistered type. */
  definition: WidgetTypeDefinition | null;
  /** Patches the selected widget (query, options, placement); one undo step per call. */
  onChangeWidget: (patch: Partial<Widget>) => void;
  /** Replaces the whole document (page settings, filters); one undo step per call. */
  onChangeDocument: (next: Page) => void;
  onRemove: () => void;
  /** The tenant's metrics and dimensions for the query builder. */
  catalog: CatalogState;
  /** What the selected widget's live query last returned (refusal message, warnings). */
  preview: PreviewState | null | undefined;
}
