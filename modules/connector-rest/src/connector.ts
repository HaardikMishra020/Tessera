import {
  DEFAULT_STREAM,
  fetchedRecord,
  type ConnectorDefinition,
  type ConnectorStream,
  type ConnectorTestResult,
  type FetchPage,
} from '@tessera/connector-sdk';
import { REST_SECRET_FIELDS, restConfigSchema, type RestConfig } from './config';
import { asScalar, isRootPath, maxScalar, valueAtPath, type ScalarValue } from './path';

export type FetchImpl = typeof globalThis.fetch;

export interface RestConnectorOptions {
  /** Injected in tests; defaults to the global fetch. */
  fetchImpl?: FetchImpl;
  /** Milliseconds before a request is abandoned. */
  timeoutMs?: number;
}

export const REST_CONNECTOR_KEY = 'rest_api';
const DEFAULT_TIMEOUT_MS = 15_000;

/**
 * What the worker stores after a successful run. The pagination fields record where the run
 * ended; `incremental` is the highest `checkpointPath` value seen and is the only field a later
 * run reads (R2.13: the incremental parameter is fed from the checkpoint).
 */
export interface RestCheckpoint {
  page?: number;
  cursor?: string;
  nextUrl?: string;
  incremental?: ScalarValue;
}

export type RestConnectorErrorCode = 'http_error' | 'not_json' | 'records_path' | 'network';

export class RestConnectorError extends Error {
  constructor(
    readonly code: RestConnectorErrorCode,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'RestConnectorError';
  }
}

/** Where the next request goes: the configured URL plus parameters, or a server-provided URL. */
interface RequestPlan {
  url: string;
  params: Record<string, string>;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function authHeaders(auth: RestConfig['auth']): Record<string, string> {
  switch (auth.kind) {
    case 'none':
      return {};
    case 'bearer':
      return { authorization: `Bearer ${auth.token}` };
    case 'basic':
      return {
        authorization: `Basic ${Buffer.from(`${auth.username}:${auth.password}`, 'utf8').toString('base64')}`,
      };
    case 'header':
      return { [auth.name]: auth.value };
  }
}

/** Builds the request for one page. Parameters go on the query string for GET and POST alike. */
export function buildRequest(
  config: RestConfig,
  plan: RequestPlan,
): { url: string; init: RequestInit } {
  const url = new URL(plan.url, config.url);
  for (const [k, v] of Object.entries(plan.params)) url.searchParams.set(k, v);
  const headers: Record<string, string> = {
    accept: 'application/json',
    ...(config.headers ?? {}),
    ...authHeaders(config.auth),
  };
  const init: RequestInit = { method: config.method, headers, redirect: 'follow' };
  if (config.method === 'POST' && config.body !== undefined) {
    if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type'))
      headers['content-type'] = 'application/json';
    init.body = JSON.stringify(config.body);
  }
  return { url: url.toString(), init };
}

/** The first request of a run: configured query, pagination start and the incremental parameter. */
export function initialPlan(config: RestConfig, checkpoint: RestCheckpoint | null): RequestPlan {
  const params: Record<string, string> = { ...(config.query ?? {}) };
  const { pagination, incremental } = config;
  if (pagination.kind === 'page') {
    params[pagination.param] = String(pagination.start);
    if (pagination.sizeParam && pagination.size !== undefined)
      params[pagination.sizeParam] = String(pagination.size);
  }
  if (incremental) {
    const since = checkpoint?.incremental ?? incremental.initial;
    if (since !== undefined) params[incremental.param] = String(since);
  }
  return { url: config.url, params };
}

function readCheckpoint(checkpoint: unknown): RestCheckpoint | null {
  if (checkpoint === null || typeof checkpoint !== 'object') return null;
  const value = (checkpoint as Record<string, unknown>)['incremental'];
  const incremental = asScalar(value);
  return incremental === null ? {} : { incremental };
}

function recordsOf(document: unknown, recordsPath: string): unknown[] | null {
  const value = isRootPath(recordsPath) ? document : valueAtPath(document, recordsPath);
  return Array.isArray(value) ? value : null;
}

function recordsPathLabel(recordsPath: string): string {
  return isRootPath(recordsPath) ? 'the response root' : `"${recordsPath}"`;
}

async function requestJson(
  fetchImpl: FetchImpl,
  request: { url: string; init: RequestInit },
  timeoutMs: number,
): Promise<{ status: number; document: unknown }> {
  const host = hostOf(request.url);
  let response: Response;
  try {
    response = await fetchImpl(request.url, {
      ...request.init,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new RestConnectorError(
      'network',
      `Could not reach ${host}: ${e instanceof Error ? e.message : String(e)}.`,
    );
  }
  const { status } = response;
  if (!response.ok) {
    const hint =
      status === 401 || status === 403
        ? 'check the authentication settings'
        : status === 404
          ? 'check the URL'
          : status === 429
            ? 'the API is rate limiting; lower the schedule frequency'
            : status >= 500
              ? 'the API reported a server error; try again later'
              : 'check the URL, method and parameters';
    throw new RestConnectorError('http_error', `${host} answered HTTP ${status}; ${hint}.`, status);
  }
  const text = await response.text();
  try {
    return { status, document: text === '' ? null : (JSON.parse(text) as unknown) };
  } catch {
    throw new RestConnectorError(
      'not_json',
      `${host} answered HTTP ${status} but the body is not JSON; check the URL and the accept headers.`,
      status,
    );
  }
}

interface PageResult {
  records: unknown[];
  next: RequestPlan | null;
}

/** Reads the records of one response and works out whether and where a next page exists. */
function interpretPage(
  config: RestConfig,
  plan: RequestPlan,
  document: unknown,
  pageNumber: number,
): PageResult {
  const records = recordsOf(document, config.recordsPath);
  if (records === null)
    throw new RestConnectorError(
      'records_path',
      `No array was found at ${recordsPathLabel(config.recordsPath)} in the response; check recordsPath.`,
    );
  const { pagination } = config;
  if (records.length === 0) return { records, next: null };
  switch (pagination.kind) {
    case 'none':
      return { records, next: null };
    case 'page': {
      if (pagination.size !== undefined && records.length < pagination.size)
        return { records, next: null };
      return {
        records,
        next: {
          url: plan.url,
          params: { ...plan.params, [pagination.param]: String(pageNumber + 1) },
        },
      };
    }
    case 'cursor': {
      const cursor = asScalar(valueAtPath(document, pagination.cursorPath));
      if (cursor === null) return { records, next: null };
      return {
        records,
        next: { url: plan.url, params: { ...plan.params, [pagination.param]: String(cursor) } },
      };
    }
    case 'next_url': {
      const nextUrl = valueAtPath(document, pagination.path);
      if (typeof nextUrl !== 'string' || nextUrl === '') return { records, next: null };
      // The server's URL already carries every parameter it needs, including the incremental one.
      return { records, next: { url: nextUrl, params: {} } };
    }
  }
}

function checkpointFor(
  config: RestConfig,
  plan: RequestPlan,
  pageNumber: number,
  incremental: ScalarValue | null,
): RestCheckpoint {
  const checkpoint: RestCheckpoint = {};
  const { pagination } = config;
  if (pagination.kind === 'page') checkpoint.page = pageNumber;
  else if (pagination.kind === 'cursor') {
    const cursor = plan.params[pagination.param];
    if (cursor !== undefined) checkpoint.cursor = cursor;
  } else if (pagination.kind === 'next_url' && plan.url !== config.url) {
    checkpoint.nextUrl = plan.url;
  }
  if (incremental !== null) checkpoint.incremental = incremental;
  return checkpoint;
}

function toRecords(config: RestConfig, records: unknown[]) {
  return records.map((record) => {
    const id = config.idField ? asScalar(valueAtPath(record, config.idField)) : null;
    return fetchedRecord(record, id === null ? null : String(id));
  });
}

function pageNumberOf(config: RestConfig, plan: RequestPlan, fallback: number): number {
  if (config.pagination.kind !== 'page') return fallback;
  const raw = Number(plan.params[config.pagination.param]);
  return Number.isInteger(raw) ? raw : fallback;
}

export function createRestConnector(
  options: RestConnectorOptions = {},
): ConnectorDefinition<RestConfig> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return {
    key: REST_CONNECTOR_KEY,
    name: 'REST API',
    description:
      'Reads records from a JSON HTTP API with configurable authentication, pagination and an incremental parameter.',
    configSchema: restConfigSchema,
    secretFields: REST_SECRET_FIELDS,

    async test(config): Promise<ConnectorTestResult> {
      const plan = initialPlan(config, null);
      const host = hostOf(config.url);
      try {
        const { status, document } = await requestJson(
          fetchImpl,
          buildRequest(config, plan),
          timeoutMs,
        );
        const records = recordsOf(document, config.recordsPath);
        if (records === null)
          return {
            ok: false,
            message: `${host} answered HTTP ${status} but no array was found at ${recordsPathLabel(config.recordsPath)}; check recordsPath.`,
          };
        const noun = records.length === 1 ? 'record' : 'records';
        return {
          ok: true,
          message: `${host} answered HTTP ${status} with ${records.length} ${noun} at ${recordsPathLabel(config.recordsPath)}.`,
        };
      } catch (e) {
        if (e instanceof RestConnectorError) return { ok: false, message: e.message };
        throw e;
      }
    },

    async discoverStreams(config): Promise<ConnectorStream[]> {
      return [{ key: DEFAULT_STREAM, name: hostOf(config.url), description: config.url }];
    },

    async describeSchema(config) {
      const { document } = await requestJson(
        fetchImpl,
        buildRequest(config, initialPlan(config, null)),
        timeoutMs,
      );
      const records = recordsOf(document, config.recordsPath) ?? [];
      const columns = new Set<string>();
      for (const record of records)
        if (record !== null && typeof record === 'object' && !Array.isArray(record))
          for (const key of Object.keys(record)) columns.add(key);
      return { columns: [...columns] };
    },

    async *fetch(config, _stream, rawCheckpoint): AsyncIterable<FetchPage> {
      const previous = readCheckpoint(rawCheckpoint);
      let incremental: ScalarValue | null = previous?.incremental ?? null;
      let plan: RequestPlan | null = initialPlan(config, previous);
      let pageNumber = config.pagination.kind === 'page' ? config.pagination.start : 1;
      let fetched = 0;
      while (plan !== null) {
        pageNumber = pageNumberOf(config, plan, pageNumber);
        const { document } = await requestJson(fetchImpl, buildRequest(config, plan), timeoutMs);
        const result = interpretPage(config, plan, document, pageNumber);
        fetched += 1;
        if (config.incremental) {
          for (const record of result.records)
            incremental = maxScalar(
              incremental,
              asScalar(valueAtPath(record, config.incremental.checkpointPath)),
            );
        }
        const next = fetched >= config.pageLimit ? null : result.next;
        yield {
          records: toRecords(config, result.records),
          checkpoint: checkpointFor(config, plan, pageNumber, incremental),
          done: next === null,
        };
        plan = next;
        pageNumber += 1;
      }
    },
  };
}
