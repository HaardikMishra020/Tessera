'use client';

/**
 * The builder's calls to the configuration API (R4.10, R4.11): save a page draft with the version
 * it was edited from (optimistic concurrency: the API answers 409 with the current version when
 * someone else saved in between), publish, and read and save the menu draft. All through the
 * same `/api/v1` proxy as the JSON editor, so they run as the signed-in user.
 */
import { menuSchema, type Menu, type Page } from '@tessera/schemas';
import type { ConfigObjectView } from '@/lib/admin/types';
import { callApi, callJson, type ApiOutcome } from '../client-api';

function path(kind: 'pages' | 'menus', key: string): string {
  return `/config/${kind}/${encodeURIComponent(key)}`;
}

/** Saves the page as a new draft version; `version` is the draft it was edited from (0 when new). */
export function savePageDraft(
  document: Page,
  version: number | null,
): Promise<ApiOutcome<ConfigObjectView>> {
  return callJson<ConfigObjectView>(
    `${path('pages', document.key)}?version=${version ?? 0}`,
    'PUT',
    document,
  );
}

export function publishConfig(
  kind: 'pages' | 'menus',
  key: string,
): Promise<ApiOutcome<ConfigObjectView>> {
  return callJson<ConfigObjectView>(`${path(kind, key)}/publish`, 'POST');
}

export interface MenuDraft {
  menu: Menu | null;
  /** The draft version to save against; 0 when the menu does not exist yet. */
  version: number;
}

/** The menu's draft, or an empty one when the tenant has no menu yet. */
export async function loadMenuDraft(
  menuKey: string,
): Promise<{ ok: true; draft: MenuDraft } | { ok: false; message: string }> {
  const result = await callApi<ConfigObjectView>(`${path('menus', menuKey)}?state=draft`);
  if (!result.ok) {
    if (result.status === 404) return { ok: true, draft: { menu: null, version: 0 } };
    return { ok: false, message: result.message };
  }
  const parsed = menuSchema.safeParse(result.body.document);
  if (!parsed.success)
    return {
      ok: false,
      message: `The menu draft does not pass the menu schema; fix it on the menu's page first.`,
    };
  return { ok: true, draft: { menu: parsed.data, version: result.body.draftVersion } };
}

export function saveMenuDraft(menu: Menu, version: number): Promise<ApiOutcome<ConfigObjectView>> {
  return callJson<ConfigObjectView>(`${path('menus', menu.key)}?version=${version}`, 'PUT', menu);
}
