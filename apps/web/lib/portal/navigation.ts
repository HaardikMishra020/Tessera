/** URL helpers shared by the portal routes. */

export type SearchParams = Record<string, string | string[] | undefined>;

/** The query string a request arrived with, rebuilt from Next's parsed search params. */
export function searchString(params: SearchParams): string {
  const out = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    for (const v of Array.isArray(value) ? value : [value]) out.append(key, v);
  }
  const text = out.toString();
  return text ? `?${text}` : '';
}

/** Where a signed-out visitor is sent; they come back to the same page and filters afterwards. */
export function signInUrl(next: string): string {
  return `/sign-in?next=${encodeURIComponent(next)}`;
}

/** Only a path on this origin may be returned to after sign-in; anything else goes home. */
export function safeNextPath(next: string | string[] | undefined): string {
  const candidate = Array.isArray(next) ? next[0] : next;
  if (!candidate || !candidate.startsWith('/') || candidate.startsWith('//')) return '/';
  return candidate;
}
