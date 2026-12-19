'use client';

import {
  addField,
  applyArchetype,
  deleteField,
  FIELD_TYPE_OPTIONS,
  fieldsOf,
  formatSynonyms,
  moveField,
  parseSynonyms,
  setFieldType,
  timeFieldCandidates,
  toggleNaturalKey,
  updateField,
  withCategoryOptions,
  type ArchetypeTemplate,
  type EntityTypeDoc,
  type FieldDoc,
} from '@/lib/admin/entity-type-form';
import { errorAt, splitList, withOptional } from '@/lib/admin/forms';
import { BufferedInput } from './buffered-input';
import {
  DocumentEditor,
  type DocumentEditorProps,
  type DocumentFormProps,
} from './document-editor';
import {
  CheckboxInput,
  FieldError,
  ListItem,
  SelectInput,
  TextArea,
  TextInput,
  type Option,
} from './inputs';
import formStyles from './forms.module.css';

export interface EntityTypeFormProps extends DocumentFormProps<EntityTypeDoc> {
  mode: 'create' | 'edit';
  /** Templates to start from; offered on create only. */
  archetypes?: readonly ArchetypeTemplate[];
  /** The tenant's entity types, for reference fields. */
  entityTypes: readonly { key: string; name: string }[];
}

const joinLines = (values: string[]): string => values.join('\n');

/** The type's own inputs: only the selected type's options are shown (R9.7). */
function TypeOptions({
  field,
  path,
  testId,
  referenceOptions,
  errors,
  onChange,
}: {
  field: FieldDoc;
  path: string;
  testId: string;
  referenceOptions: readonly Option[];
  errors: Readonly<Record<string, string>>;
  onChange: (next: FieldDoc) => void;
}) {
  switch (field.type) {
    case 'category':
      return (
        <div className={formStyles.row}>
          <BufferedInput
            label="Values"
            multiline
            value={field.options?.values ?? []}
            format={joinLines}
            parse={splitList}
            onChange={(values) =>
              onChange(withCategoryOptions(field, { ...field.options, values }))
            }
            hint="One per line or comma separated. Leave empty to accept any value."
            error={errorAt(errors, `${path}.options.values`, true)}
            testId={`${testId}-values`}
          />
          <BufferedInput
            label="Synonyms"
            multiline
            value={field.options?.synonyms ?? {}}
            format={formatSynonyms}
            parse={parseSynonyms}
            onChange={(synonyms) =>
              onChange(withCategoryOptions(field, { ...field.options, synonyms }))
            }
            hint="One per line, as from = to."
            placeholder="y = yes"
            error={errorAt(errors, `${path}.options.synonyms`, true) ?? errors[`${path}.options`]}
            testId={`${testId}-synonyms`}
          />
        </div>
      );
    case 'money':
      return (
        <TextInput
          label="Currency"
          value={field.currency}
          onChange={(currency) =>
            onChange(withOptional(field, 'currency', currency.trim().toUpperCase()))
          }
          placeholder="GBP"
          hint="Three-letter code, when every value shares one."
          error={errors[`${path}.currency`]}
          testId={`${testId}-currency`}
        />
      );
    case 'quantity':
      return (
        <TextInput
          label="Unit"
          value={field.unit}
          onChange={(unit) => onChange(withOptional(field, 'unit', unit))}
          placeholder="kg"
          error={errors[`${path}.unit`]}
          testId={`${testId}-unit`}
        />
      );
    case 'reference':
      return (
        <SelectInput
          label="Refers to"
          value={field.referenceTo}
          options={referenceOptions}
          onChange={(referenceTo) => onChange(withOptional(field, 'referenceTo', referenceTo))}
          error={errors[`${path}.referenceTo`]}
          testId={`${testId}-reference`}
        />
      );
    default:
      return null;
  }
}

/** The Form tab of an entity type (Spec 09, R9.7 to R9.9). */
export function EntityTypeForm({
  value,
  onChange,
  errors,
  mode,
  archetypes = [],
  entityTypes,
}: EntityTypeFormProps) {
  const fields = fieldsOf(value);
  const naturalKey = Array.isArray(value.naturalKey) ? value.naturalKey : [];
  const referenceOptions = entityTypes
    .filter((t) => t.key !== value.key)
    .map((t) => ({ value: t.key, label: `${t.name} (${t.key})` }));
  const timeOptions = timeFieldCandidates(fields)
    .filter((f) => f.key)
    .map((f) => ({ value: f.key, label: `${f.name || f.key} (${f.key})` }));

  return (
    <>
      {mode === 'create' && archetypes.length > 0 ? (
        <SelectInput
          label="Start from an archetype"
          value={value.archetype}
          emptyLabel="None"
          options={archetypes.map((a) => ({ value: a.key, label: `${a.name}: ${a.description}` }))}
          onChange={(key) => {
            const archetype = archetypes.find((a) => a.key === key);
            onChange(
              archetype ? applyArchetype(value, archetype) : withOptional(value, 'archetype', key),
            );
          }}
          hint="Replaces the field list with the archetype's fields."
          testId="entity-type-archetype"
        />
      ) : null}
      <div className={formStyles.row}>
        <TextInput
          label="Key"
          value={value.key}
          onChange={(key) => onChange({ ...value, key })}
          readOnly={mode === 'edit'}
          placeholder="lower_snake_case"
          hint={mode === 'edit' ? 'The key cannot be changed.' : undefined}
          error={errors['key']}
          testId="entity-type-key"
        />
        <TextInput
          label="Name"
          value={value.name}
          onChange={(name) => onChange({ ...value, name })}
          error={errors['name']}
          testId="entity-type-name"
        />
      </div>
      <TextArea
        label="Description"
        value={value.description}
        rows={2}
        onChange={(description) => onChange(withOptional(value, 'description', description))}
        error={errors['description']}
        testId="entity-type-description"
      />

      <fieldset className={formStyles.fieldset} data-testid="entity-type-fields">
        <legend>Fields</legend>
        <FieldError message={errors['fields']} testId="entity-type-fields-error" />
        {fields.map((field, index) => {
          const path = `fields.${index}`;
          const testId = `entity-type-field-${index}`;
          const title = field.name || field.key || `Field ${index + 1}`;
          return (
            <ListItem
              key={index}
              title={title}
              index={index}
              count={fields.length}
              onMove={(to) => onChange(moveField(value, index, to))}
              onRemove={() => onChange(deleteField(value, index))}
              testId={testId}
            >
              <div className={formStyles.row}>
                <TextInput
                  label="Key"
                  value={field.key}
                  onChange={(key) => onChange(updateField(value, index, { ...field, key }))}
                  error={errors[`${path}.key`]}
                  testId={`${testId}-key`}
                />
                <TextInput
                  label="Name"
                  value={field.name}
                  onChange={(name) => onChange(updateField(value, index, { ...field, name }))}
                  error={errors[`${path}.name`]}
                  testId={`${testId}-name`}
                />
                <SelectInput
                  label="Type"
                  value={field.type}
                  options={FIELD_TYPE_OPTIONS}
                  onChange={(type) => onChange(setFieldType(value, index, type))}
                  error={errors[`${path}.type`]}
                  testId={`${testId}-type`}
                />
              </div>
              <TypeOptions
                field={field}
                path={path}
                testId={testId}
                referenceOptions={referenceOptions}
                errors={errors}
                onChange={(next) => onChange(updateField(value, index, next))}
              />
              <TextInput
                label="Description"
                value={field.description}
                onChange={(description) =>
                  onChange(
                    updateField(value, index, withOptional(field, 'description', description)),
                  )
                }
                error={errors[`${path}.description`]}
                testId={`${testId}-description`}
              />
              <CheckboxInput
                label="Required"
                checked={field.required === true}
                onChange={(required) =>
                  onChange(
                    updateField(
                      value,
                      index,
                      withOptional(field, 'required', required || undefined),
                    ),
                  )
                }
                testId={`${testId}-required`}
              />
            </ListItem>
          );
        })}
        <div>
          <button
            type="button"
            className={formStyles.small}
            onClick={() => onChange(addField(value))}
            data-testid="entity-type-field-add"
          >
            Add field
          </button>
        </div>
      </fieldset>

      <fieldset className={formStyles.fieldset} data-testid="entity-type-natural-key">
        <legend>Natural key</legend>
        <span className={formStyles.hint}>The fields whose values together identify a record.</span>
        <div className={formStyles.row}>
          {fields
            .filter((f) => f.key)
            .map((f) => (
              <CheckboxInput
                key={f.key}
                label={f.name ? `${f.name} (${f.key})` : f.key}
                checked={naturalKey.includes(f.key)}
                onChange={(on) => onChange(toggleNaturalKey(value, f.key, on))}
                testId={`entity-type-natural-key-${f.key}`}
              />
            ))}
        </div>
        <FieldError
          message={errorAt(errors, 'naturalKey', true)}
          testId="entity-type-natural-key-error"
        />
      </fieldset>

      <SelectInput
        label="Time field"
        value={value.timeField}
        emptyLabel="None"
        options={timeOptions}
        onChange={(timeField) => onChange(withOptional(value, 'timeField', timeField))}
        hint="A date or timestamp field used as the default time."
        error={errors['timeField']}
        testId="entity-type-time-field"
      />
    </>
  );
}

/** The entity type editor: the form above as the Form tab of a `DocumentEditor`. */
export function EntityTypeEditor({
  mode,
  archetypes,
  entityTypes,
  ...editor
}: Omit<DocumentEditorProps<EntityTypeDoc>, 'form'> &
  Pick<EntityTypeFormProps, 'mode' | 'archetypes' | 'entityTypes'>) {
  return (
    <DocumentEditor<EntityTypeDoc>
      {...editor}
      form={(props) => (
        <EntityTypeForm
          {...props}
          mode={mode}
          entityTypes={entityTypes}
          {...(archetypes ? { archetypes } : {})}
        />
      )}
    />
  );
}
