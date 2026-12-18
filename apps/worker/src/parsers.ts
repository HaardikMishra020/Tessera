import type { ParserRow } from '@tessera/db';
import { MappingParser, type NormaliseLocale, type Parser } from '@tessera/parser-sdk';
import { mappingParserSchema } from '@tessera/schemas';

/**
 * Parser registry for the worker (and the API preview). AI parsers (Spec 03) do not come through
 * here: the parse step hands them to `parseWithAi`, which needs the gateway and the documents.
 * Code parsers arrive with Spec 06. Unknown kinds fail the job loudly rather than writing nothing.
 */
export function parserFactory(row: ParserRow): { parser: Parser; locale: NormaliseLocale } {
  if (row.kind === 'mapping') {
    const definition = mappingParserSchema.parse(row.definition);
    return {
      parser: new MappingParser({ entityTypeId: row.entityTypeId, definition }),
      locale: {
        decimal: definition.locale.decimal,
        dateFormat: definition.locale.dateFormat,
        timezone: definition.locale.timezone,
        currency: definition.locale.currency,
      },
    };
  }
  throw new Error(`no parser implementation for kind "${row.kind}" (parser ${row.id})`);
}
