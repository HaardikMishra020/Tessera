/**
 * Server-side loading of the configuration the portal renders (R1.32, R1.35). Every call goes to
 * the API on behalf of the current request; the API decides what the caller may see. Documents
 * are parsed with the shared Zod schemas before they reach a component, so the renderer works on
 * typed configuration and never on raw JSON.
 */
import { menuSchema, pageSchema, type Menu, type Page } from '@tessera/schemas';
import { apiFetch } from '@/lib/api';

export type ConfigState = 'draft' | 'published';

/** The relevant part of the API's `ConfigObjectView`. */
interface ConfigObjectBody {
  state: ConfigState;
  version: number;
  document: unknown;
}

interface ConfigSummaryBody {
  key: string;
  name: string;
  publishedVersion: number | null;
}

interface ApiErrorBody {
  message?: string;
}

async function messageOf(res: Response, fallback: string): Promise<string> {
  const body = (await res.json().catch(() => null)) as ApiErrorBody | null;
  return body?.message ?? fallback;
}

export type PageLoad =
  | { kind: 'ok'; page: Page; state: ConfigState; version: number }
  | { kind: 'not_found' }
  /** The API refused: the page must show the refusal and nothing else (R1.35). */
  | { kind: 'forbidden'; message: string }
  | { kind: 'error'; message: string };

/** The published page, or its draft when `state` is `draft` (the API requires `pages.preview`). */
export async function loadPage(key: string, state: ConfigState): Promise<PageLoad> {
  const search = state === 'draft' ? '?state=draft' : '';
  const res = await apiFetch(`/config/pages/${encodeURIComponent(key)}${search}`);
  if (res.status === 404) return { kind: 'not_found' };
  if (res.status === 403) {
    return { kind: 'forbidden', message: await messageOf(res, 'You may not open this page') };
  }
  if (!res.ok) {
    return {
      kind: 'error',
      message: await messageOf(res, `The page could not be loaded (${res.status})`),
    };
  }
  const body = (await res.json()) as ConfigObjectBody;
  const parsed = pageSchema.safeParse(body.document);
  if (!parsed.success) {
    return { kind: 'error', message: 'The page configuration is not valid' };
  }
  return { kind: 'ok', page: parsed.data, state: body.state, version: body.version };
}

export const MAIN_MENU_KEY = 'main';

/**
 * The menu items the caller may see: the published `main` menu filtered by the API
 * (`?visible=true`), or, when no menu is published, one item per published page the caller may
 * open (the API's list already applies the page permission).
 */
export async function loadMenu(): Promise<Menu['items']> {
  const res = await apiFetch(`/config/menus/${MAIN_MENU_KEY}?visible=true`);
  if (res.ok) {
    const body = (await res.json()) as ConfigObjectBody;
    const parsed = menuSchema.safeParse(body.document);
    return parsed.success ? parsed.data.items : [];
  }
  if (res.status !== 404) return [];
  const list = await apiFetch('/config/pages');
  if (!list.ok) return [];
  const pages = (await list.json()) as ConfigSummaryBody[];
  return pages
    .filter((p) => p.publishedVersion !== null)
    .map((p) => ({ label: p.name, pageKey: p.key }));
}
