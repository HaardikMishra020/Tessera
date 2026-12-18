/**
 * Google Sheets links come in several shapes (`/edit#gid=`, `/edit?gid=`, `/export?gid=`, bare
 * `/d/<id>`); all carry the spreadsheet id after `/spreadsheets/d/` and, optionally, a tab id
 * (`gid`). Published-to-web links (`/d/e/<id>/pub...`) use a different id space and export
 * endpoint and are not accepted.
 */
export interface SpreadsheetLink {
  spreadsheetId: string;
  /** Tab id from the link, or null when the link names none. */
  gid: string | null;
}

/** Spreadsheet ids are long opaque tokens; `/d/e/<id>` is the published-to-web namespace. */
const SPREADSHEET_PATH =
  /^\/spreadsheets(?:\/u\/\d+)?\/d\/(?!e(?:\/|$))([A-Za-z0-9_-]{10,})(?:\/|$)/;
const GID = /^\d+$/;

export const DEFAULT_GID = '0';

function gidFrom(params: URLSearchParams): string | null {
  const value = params.get('gid');
  return value !== null && GID.test(value) ? value : null;
}

/** Parses a Google Sheets link; returns null for anything that is not a `/spreadsheets/d/<id>` link. */
export function parseSpreadsheetLink(url: string): SpreadsheetLink | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'docs.google.com') return null;
  const match = SPREADSHEET_PATH.exec(parsed.pathname);
  const spreadsheetId = match?.[1];
  if (!spreadsheetId) return null;
  // The fragment wins over the query because the editor keeps the active tab there.
  const fragment = new URLSearchParams(parsed.hash.replace(/^#/, ''));
  const gid = gidFrom(fragment) ?? gidFrom(parsed.searchParams);
  return { spreadsheetId, gid };
}

export function isSpreadsheetLink(url: string): boolean {
  return parseSpreadsheetLink(url) !== null;
}

/** The CSV export endpoint for one tab; works for sheets shared with anyone who has the link. */
export function exportUrl(spreadsheetId: string, gid: string): string {
  const url = new URL(`https://docs.google.com/spreadsheets/d/${spreadsheetId}/export`);
  url.searchParams.set('format', 'csv');
  url.searchParams.set('gid', gid);
  return url.toString();
}
