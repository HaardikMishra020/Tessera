'use client';

import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { MODULE_WEB_MANIFESTS } from '@/generated/modules';
import { moduleWidgetTypeKeys } from '@/lib/portal/widget-types';

/**
 * The widget types the current tenant may not use: those of modules it has not enabled (Spec 06,
 * R6.2, R6.4). A server component reads them from `GET /modules/enabled` and provides them; the
 * builder palette leaves them out and the portal renders a neutral placeholder in their place.
 * Without a provider nothing is hidden, which is what component tests of core widgets want.
 */
const HiddenWidgetTypes = createContext<ReadonlySet<string>>(new Set());

export function WidgetAvailabilityProvider({
  hiddenWidgetTypes,
  children,
}: {
  /** Keys from `GET /modules/enabled`; null when unknown, which hides every module widget type. */
  hiddenWidgetTypes: readonly string[] | null;
  children: ReactNode;
}) {
  const hidden = useMemo(
    () => new Set(hiddenWidgetTypes ?? moduleWidgetTypeKeys(MODULE_WEB_MANIFESTS)),
    [hiddenWidgetTypes],
  );
  return <HiddenWidgetTypes.Provider value={hidden}>{children}</HiddenWidgetTypes.Provider>;
}

export function useHiddenWidgetTypes(): ReadonlySet<string> {
  return useContext(HiddenWidgetTypes);
}
