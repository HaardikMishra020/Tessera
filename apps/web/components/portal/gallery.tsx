'use client';

import { WidgetGallery } from '@tessera/widgets';
import { portalWidgetRegistry } from './widget-registry';

/** Every registered widget type with its examples, for eyeballing during development (R1.33). */
export function PortalGallery() {
  return <WidgetGallery widgetTypes={portalWidgetRegistry().list()} />;
}
