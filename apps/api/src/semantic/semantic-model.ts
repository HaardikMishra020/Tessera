import type { EntityTypeRow, SemanticDefinitionRow } from '@tessera/db';
import {
  buildModel,
  type DimensionDef,
  type EntityTypeDef,
  type MetricDef,
  type RelationDef,
  type SemanticModel,
  type SemanticModelDefinition,
} from '@tessera/semantic';
import { dimensionSchema, metricSchema } from '@tessera/schemas';

/**
 * The tenant's semantic model from its configuration (R1.25): entity types give the fields,
 * reference fields give the relations, and the stored dimension and metric documents give the
 * rest. Pure, so a definition can be checked by building the model it would produce.
 */
export function modelDefinitionOf(
  entityTypes: readonly EntityTypeRow[],
  definitions: readonly SemanticDefinitionRow[],
): SemanticModelDefinition {
  const types: EntityTypeDef[] = entityTypes
    .filter((t) => t.status === 'active')
    .map((t) => ({
      id: t.id,
      key: t.key,
      name: t.definition.name,
      fields: t.definition.fields.map((f) => ({
        key: f.key,
        name: f.name,
        type: f.type,
        ...(f.referenceTo ? { referenceTo: f.referenceTo } : {}),
        ...(f.currency ? { currency: f.currency } : {}),
        ...(f.unit ? { unit: f.unit } : {}),
      })),
      ...(t.definition.timeField ? { timeField: t.definition.timeField } : {}),
      ...(t.definition.readPermission ? { readPermission: t.definition.readPermission } : {}),
    }));
  const relations: RelationDef[] = types.flatMap((t) =>
    t.fields
      .filter((f) => f.type === 'reference' && f.referenceTo)
      .map((f) => ({ fromEntity: t.key, field: f.key, toEntity: f.referenceTo ?? '' })),
  );
  const dimensions: DimensionDef[] = [];
  const metrics: MetricDef[] = [];
  for (const row of definitions) {
    // Stored documents were validated on write; parse again so a hand-edited row cannot poison callers.
    if (row.kind === 'dimension') dimensions.push(dimensionSchema.parse(row.definition));
    else metrics.push(metricSchema.parse(row.definition) as MetricDef);
  }
  return { entityTypes: types, dimensions, metrics, relations };
}

export function modelOf(
  entityTypes: readonly EntityTypeRow[],
  definitions: readonly SemanticDefinitionRow[],
): SemanticModel {
  return buildModel(modelDefinitionOf(entityTypes, definitions));
}
