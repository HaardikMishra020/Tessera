import type { ParserRow } from '@tessera/db';
import type { NormaliseLocale, Parser } from '@tessera/parser-sdk';

/**
 * Parser registry for the worker. Task T1.9 adds the mapping parser; ai and code parsers arrive
 * with Specs 03 and 06. Unknown kinds fail the job loudly rather than silently writing nothing.
 */
export function parserFactory(row: ParserRow, locale: NormaliseLocale): Parser {
  void locale;
  throw new Error(`no parser implementation for kind "${row.kind}" (parser ${row.id})`);
}
