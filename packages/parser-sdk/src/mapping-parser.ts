import type { MappingParser as MappingDefinition } from '@tessera/schemas';
import type { Parser, RawRecordInput } from './parser';
import { TRANSFORM_ERROR, type CandidateRecord } from './pipeline';
import { applyPipeline, TransformError, type CellValue } from './transforms';

export interface MappingParserOptions {
  /** Id of the entity type the definition's `entityType` key resolves to in this tenant. */
  entityTypeId: string;
  definition: MappingDefinition;
}

/** How one row was mapped, for the preview endpoint (R1.23). */
export interface MappedRow {
  data: Record<string, unknown>;
  /** Transform failures per target field; the pipeline will reject the candidate for these. */
  errors: { field: string; message: string }[];
}

/**
 * The declarative mapping parser (R1.22): source column → target field through a transform
 * pipeline. A transform failure does not stop the row: the field is reported and left out, so the
 * candidate is rejected later with every problem listed at once.
 */
export class MappingParser implements Parser {
  readonly kind = 'mapping' as const;

  constructor(private readonly options: MappingParserOptions) {}

  mapRow(row: Readonly<Record<string, string>>): MappedRow {
    const { definition } = this.options;
    const data: Record<string, unknown> = {};
    const errors: { field: string; message: string }[] = [];
    const ctx = { row, timezone: definition.locale.timezone };
    for (const column of definition.columns) {
      const input: CellValue = column.source === null ? null : (row[column.source] ?? null);
      try {
        const value = applyPipeline(input, column.transforms, ctx);
        if (value !== null && value !== '') data[column.target] = value;
      } catch (e) {
        errors.push({
          field: column.target,
          message:
            e instanceof TransformError
              ? `${e.op}: ${e.message}`
              : e instanceof Error
                ? e.message
                : String(e),
        });
      }
    }
    return { data, errors };
  }

  async parse(raw: RawRecordInput): Promise<CandidateRecord[]> {
    const row = rowOf(raw.payload);
    if (!row) return [];
    const mapped = this.mapRow(row);
    // Keep the error list on the candidate so the pipeline can report transform failures together
    // with validation failures: a field named here is guaranteed to fail normalisation.
    const data = { ...mapped.data };
    for (const err of mapped.errors) data[err.field] = { [TRANSFORM_ERROR]: err.message };
    return [{ entityTypeId: this.options.entityTypeId, data, confidence: 1, rawRecordId: raw.id }];
  }
}

function rowOf(payload: unknown): Record<string, string> | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(payload as Record<string, unknown>))
    out[k] = v === null || v === undefined ? '' : String(v);
  return out;
}

/** Column names a mapping expects that the uploaded file does not have. */
export function missingColumns(
  definition: MappingDefinition,
  columns: readonly string[],
): string[] {
  const have = new Set(columns);
  const wanted = new Set<string>();
  for (const c of definition.columns) {
    if (c.source !== null) wanted.add(c.source);
    for (const t of c.transforms) if (t.op === 'concat') t.columns.forEach((x) => wanted.add(x));
  }
  return [...wanted].filter((w) => !have.has(w)).sort();
}
