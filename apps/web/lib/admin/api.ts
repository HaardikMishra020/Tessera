import { apiFetch } from '@/lib/api';

export interface ApiIssue {
  path: string;
  message: string;
}

/** A non-2xx answer from the API, carrying the stable error body the DomainErrorFilter emits. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly issues: ApiIssue[] = [],
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

interface ErrorBody {
  message?: string;
  details?: { issues?: ApiIssue[] } | null;
}

/** Server-side GET of `/api/v1<path>` for the current request; throws ApiError on a non-2xx status. */
export async function adminGet<T>(path: string): Promise<T> {
  const res = await apiFetch(path);
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as ErrorBody;
    throw new ApiError(res.status, body.message ?? `API ${path} failed with ${res.status}`, [
      ...(body.details?.issues ?? []),
    ]);
  }
  return (await res.json()) as T;
}

/** Like adminGet, but a 404 is `null` rather than an error. */
export async function adminGetOptional<T>(path: string): Promise<T | null> {
  try {
    return await adminGet<T>(path);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}
