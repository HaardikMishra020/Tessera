'use client';

import { useEffect, useState } from 'react';

/**
 * Renders a marker only after React has hydrated the page. End-to-end tests wait for it before
 * typing into the console's forms, so a keystroke can never race the hydration of a controlled
 * input. Invisible to people.
 */
export function HydrationMarker() {
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  return hydrated ? <span data-testid="hydrated" hidden /> : null;
}
