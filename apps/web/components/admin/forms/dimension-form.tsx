'use client';

import {
  entityTypeOf,
  updateDimension,
  type DimensionDoc,
  type PickerEntityType,
} from '@/lib/admin/metric-form';
import {
  DocumentEditor,
  type DocumentEditorProps,
  type DocumentFormProps,
} from './document-editor';
import { SelectInput, TextInput } from './inputs';
import formStyles from './forms.module.css';

export interface DimensionFormProps extends DocumentFormProps<DimensionDoc> {
  mode: 'create' | 'edit';
  entityTypes: readonly PickerEntityType[];
}

/** The Form tab of a dimension (Spec 09, R9.10). */
export function DimensionForm({ value, onChange, errors, mode, entityTypes }: DimensionFormProps) {
  const type = entityTypeOf(entityTypes, value.entityType);
  // On edit the key names the saved object, so it never follows the suggestion.
  const change = (patch: { entityType?: string; field?: string }) => {
    const next = updateDimension(value, patch, entityTypes);
    onChange(mode === 'edit' ? { ...next, key: value.key } : next);
  };
  return (
    <>
      <div className={formStyles.row}>
        <SelectInput
          label="Entity type"
          value={value.entityType}
          options={entityTypes.map((t) => ({ value: t.key, label: `${t.name} (${t.key})` }))}
          onChange={(entityType) => change({ entityType })}
          error={errors['entityType']}
          testId="dimension-entity-type"
        />
        <SelectInput
          label="Field"
          value={value.field}
          options={(type?.fields ?? []).map((f) => ({
            value: f.key,
            label: `${f.name} (${f.key}, ${f.type})`,
          }))}
          onChange={(field) => change({ field })}
          hint={type ? undefined : 'Choose an entity type first.'}
          error={errors['field']}
          testId="dimension-field"
        />
      </div>
      <div className={formStyles.row}>
        <TextInput
          label="Key"
          value={value.key}
          onChange={(key) => onChange({ ...value, key })}
          readOnly={mode === 'edit'}
          hint={
            mode === 'edit'
              ? 'The key cannot be changed.'
              : 'Suggested as entity_type.field until you change it.'
          }
          error={errors['key']}
          testId="dimension-key"
        />
        <TextInput
          label="Name"
          value={value.name}
          onChange={(name) => onChange({ ...value, name })}
          error={errors['name']}
          testId="dimension-name"
        />
      </div>
    </>
  );
}

/** The dimension editor: the form above as the Form tab of a `DocumentEditor`. */
export function DimensionEditor({
  mode,
  entityTypes,
  ...editor
}: Omit<DocumentEditorProps<DimensionDoc>, 'form'> &
  Pick<DimensionFormProps, 'mode' | 'entityTypes'>) {
  return (
    <DocumentEditor<DimensionDoc>
      {...editor}
      form={(props) => <DimensionForm {...props} mode={mode} entityTypes={entityTypes} />}
    />
  );
}
