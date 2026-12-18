/**
 * The one way widget data reaches the browser: `POST /api/v1/semantic/query` on the page's own
 * origin. The Next.js proxy forwards it to the API with the tenant host, and the session cookie
 * travels with it. Widgets never call this themselves; the page renderer does and passes the
 * result in (docs/CONSTITUTION.md, section 5).
 */
import type { SemanticQuery } from '@tessera/schemas';
import type { WidgetData } from '@tessera/widgets';

export const SEMANTIC_QUERY_PATH = '/api/v1/semantic/query';

/** The API's error body: `{ error, message, details }`. */
interface ApiErrorBody {
  error?: string;
  message?: string;
}

export class SemanticQueryError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(status: number, message: string, code: string | null = null) {
    super(message);
    this.name = 'SemanticQueryError';
    this.status = status;
    this.code = code;
  }
}

async function errorFrom(res: Response): Promise<SemanticQueryError> {
  const body = (await res.json().catch(() => null)) as ApiErrorBody | null;
  return new SemanticQueryError(
    res.status,
    body?.message ?? `The query failed with status ${res.status}`,
    body?.error ?? null,
  );
}

export async function runSemanticQuery(
  query: SemanticQuery,
  signal?: AbortSignal,
): Promise<WidgetData> {
  const res = await fetch(SEMANTIC_QUERY_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(query),
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) throw await errorFrom(res);
  const body = (await res.json()) as WidgetData;
  // Warnings (R2.23) travel with the data so the widget can say what a total leaves out.
  return { columns: body.columns, rows: body.rows, warnings: body.warnings ?? [] };
}
