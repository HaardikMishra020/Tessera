import type { PickerEntityType, PickerRef } from './metric-form';
import type { SemanticModelView } from './types';

/** The picker data of the dimension and metric forms, from `GET /semantic/model` (Spec 09). */
export function semanticPickers(model: SemanticModelView): {
  entityTypes: PickerEntityType[];
  dimensions: PickerRef[];
  metrics: PickerRef[];
} {
  return {
    entityTypes: model.entityTypes.map((t) => ({
      key: t.key,
      name: t.name,
      fields: t.fields.map((f) => ({ key: f.key, name: f.name, type: f.type })),
    })),
    dimensions: model.dimensions.map((d) => ({ key: d.key, name: d.name })),
    metrics: model.metrics.map((m) => ({ key: m.key, name: m.name })),
  };
}
