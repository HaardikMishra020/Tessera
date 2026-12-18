import { readFileSync } from 'node:fs';
import type { FetchImpl } from '../src/connector';

export const SHEET_ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
export const EDIT_LINK = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit#gid=0`;

export function fixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
}

export interface RecordedCall {
  url: string;
  init: RequestInit | undefined;
}

export interface FakeFetch {
  fetchImpl: FetchImpl;
  calls: RecordedCall[];
}

/** A fetch that answers every call with the same prepared response (or throws the given error). */
export function fakeFetch(respond: (call: RecordedCall) => Response | Error): FakeFetch {
  const calls: RecordedCall[] = [];
  const fetchImpl: FetchImpl = async (input, init) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const call = { url, init };
    calls.push(call);
    const result = respond(call);
    if (result instanceof Error) throw result;
    return result;
  };
  return { fetchImpl, calls };
}

export function csvResponse(bytes: Uint8Array, status = 200): Response {
  return new Response(bytes, { status, headers: { 'content-type': 'text/csv' } });
}

export function htmlResponse(bytes: Uint8Array, status = 200): Response {
  return new Response(bytes, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}

/** A CSV body with a header and `count` rows, for paging tests. */
export function generatedCsv(count: number): Uint8Array {
  const lines = ['Ref,Amount'];
  for (let i = 1; i <= count; i += 1) lines.push(`R-${i},${i * 10}`);
  return new TextEncoder().encode(lines.join('\n'));
}
