import { readFileSync } from 'node:fs';
import type { FetchImpl } from '../src/connector';

export const BASE_URL = 'https://api.example.test/v1/activities';

export function fixtureJson(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
}

export interface RecordedCall {
  url: URL;
  init: RequestInit | undefined;
  headers: Headers;
}

export interface FakeFetch {
  fetchImpl: FetchImpl;
  calls: RecordedCall[];
}

/** Answers each call from `respond`; a returned Error is thrown as a network failure. */
export function fakeFetch(
  respond: (call: RecordedCall, index: number) => Response | Error,
): FakeFetch {
  const calls: RecordedCall[] = [];
  const fetchImpl: FetchImpl = async (input, init) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
    );
    const call = { url, init, headers: new Headers(init?.headers) };
    calls.push(call);
    const result = respond(call, calls.length - 1);
    if (result instanceof Error) throw result;
    return result;
  };
  return { fetchImpl, calls };
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** Serves the three recorded pages in order, then the empty page, whatever the request says. */
export function pagedFetch(): FakeFetch {
  const bodies = ['page-1.json', 'page-2.json', 'page-3.json', 'empty.json'].map(fixtureJson);
  return fakeFetch((_call, index) => jsonResponse(bodies[Math.min(index, bodies.length - 1)]));
}
