/**
 * Server-side reading of the tenant's enabled modules for the web app (Spec 06, R6.2). Only the
 * widget type keys are needed here: pages and menu entries of disabled modules are already left
 * out by the API.
 */
import { apiFetch } from '@/lib/api';
import type { EnabledModulesBody } from '@/lib/portal/widget-types';

/**
 * The widget types the current tenant may not use, or null when the API cannot say (signed out,
 * or an error); the client then hides every module widget type, so a module's type is shown only
 * when it is known to be enabled.
 */
export async function loadHiddenWidgetTypes(): Promise<string[] | null> {
  const res = await apiFetch('/modules/enabled').catch(() => null);
  if (!res?.ok) return null;
  const body = (await res.json()) as EnabledModulesBody;
  return body.hidden.widgetTypes;
}
