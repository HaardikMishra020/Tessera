'use client';

/**
 * Browser-side calls to `/api/v1/...`. The Next.js proxy forwards them to the API with the page's
 * host and the session cookie, so a mutation runs as the signed-in user (or acting platform
 * administrator) without the browser ever knowing where the API lives.
 */

export interface ApiIssue {
  path: string;
  message: string;
}

export interface ApiFailure {
  status: number;
  message: string;
  issues: ApiIssue[];
}

export type ApiOutcome<T> = { ok: true; status: number; body: T } | ({ ok: false } & ApiFailure);

interface ErrorBody {
  message?: string;
  details?: { issues?: ApiIssue[]; currentVersion?: number } | null;
}

export async function callApi<T>(path: string, init: RequestInit = {}): Promise<ApiOutcome<T>> {
  const res = await fetch(`/api/v1${path}`, { ...init, headers: { ...(init.headers ?? {}) } });
  const text = await res.text();
  const body: unknown = text ? safeJson(text) : null;
  if (res.ok) return { ok: true, status: res.status, body: body as T };
  const err = (body ?? {}) as ErrorBody;
  let message = err.message ?? `Request failed with ${res.status}`;
  if (err.details?.currentVersion !== undefined)
    message += ` (current version ${err.details.currentVersion}; reload to edit it)`;
  return { ok: false, status: res.status, message, issues: err.details?.issues ?? [] };
}

export function callJson<T>(path: string, method: 'POST' | 'PUT' | 'DELETE', body?: unknown) {
  return callApi<T>(path, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { message: text };
  }
}

/** Parses the editor's JSON; a syntax error becomes an ordinary failure shown next to the form. */
export function parseJsonText(
  text: string,
): { ok: true; value: unknown } | { ok: false; message: string } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch (e) {
    return { ok: false, message: `Not valid JSON: ${e instanceof Error ? e.message : String(e)}` };
  }
}
