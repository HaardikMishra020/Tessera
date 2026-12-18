# @tessera/parser-sdk

The parser side of ingestion: the `Parser` interface, the declarative mapping parser with its transform library, normalisation per semantic field type, and the validate → normalise → deduplicate write pipeline (`writeCandidates`). Depends on `@tessera/schemas` only; the record store is reached through the repository interfaces a caller passes in.

- `normaliseValue(field, input, locale)` turns whatever a parser produced into the one JSON shape per type that the record store and the semantic compiler agree on (see `@tessera/semantic` README, "Physical layout"). Blank input becomes `null`.
- `parseDecimal(text, { decimal, thousands })` parses human-written numbers into canonical decimal strings; money and quantity amounts never pass through floats.
- `DEFAULT_LOCALE` is `yyyy-MM-dd`, dot decimal, UTC until the tenant sets its own (open question in PROGRESS.md).
