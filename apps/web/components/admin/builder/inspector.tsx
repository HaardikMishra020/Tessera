'use client';

import { useMemo } from 'react';
import { jsonSchemaOfZod, type Widget } from '@tessera/schemas';
import type { WidgetTypeDefinition } from '@tessera/widgets';
import { JsonSchemaFields } from '@/components/admin/json-schema-form/json-schema-fields';
import { optionErrors, replaceWidget, setOption, withQuery } from '@/lib/admin/builder-document';
import { jsonSchemaForm, type FormField } from '@/lib/admin/json-schema-form';
import type { InspectorProps } from './types';
import styles from './builder.module.css';
import { QueryBuilder } from './query-builder';
import { useBuffered } from './use-buffered';

/** The option that holds a widget's title, edited at the top of the inspector (R4.4). */
const TITLE_OPTION = 'title';

type Options = Record<string, unknown>;

function useOptionFields(definition: WidgetTypeDefinition): FormField[] {
  return useMemo(() => jsonSchemaForm(jsonSchemaOfZod(definition.optionsSchema)), [definition]);
}

function TitleField({
  options,
  onCommit,
}: {
  options: Options;
  onCommit: (options: Options) => Options;
}) {
  const buffered = useBuffered<Options, string>(
    options,
    (o) => (typeof o[TITLE_OPTION] === 'string' ? (o[TITLE_OPTION] as string) : ''),
    (text) => onCommit(setOption(options, TITLE_OPTION, text)),
  );
  return (
    <label className={styles.field}>
      Title
      <input
        value={buffered.value}
        onChange={(e) => buffered.set(e.target.value)}
        onBlur={buffered.flush}
        onKeyDown={(e) => {
          if (e.key === 'Enter') buffered.flush();
        }}
        data-testid="builder-widget-title"
      />
    </label>
  );
}

/**
 * The options form (R4.7), generated from the widget type's options schema by the same code as
 * the connector forms, with the schema's message beside each invalid field. Typing commits after
 * a pause or on leaving the form, so each edit is one undo step.
 */
function OptionsForm({
  definition,
  fields,
  options,
  onCommit,
}: {
  definition: WidgetTypeDefinition;
  fields: readonly FormField[];
  options: Options;
  onCommit: (options: Options) => Options;
}) {
  const buffered = useBuffered<Options, Options>(options, (o) => o, onCommit);
  const errors = optionErrors(definition, buffered.value);
  const rootError = errors[''];
  if (fields.length === 0) return <p className={styles.hint}>This widget has no other options.</p>;
  return (
    <div className={styles.form} onBlur={buffered.flush} data-testid="builder-options">
      <JsonSchemaFields
        fields={fields}
        value={buffered.value}
        onChange={(next) =>
          buffered.set(typeof next === 'object' && next !== null ? (next as Options) : {})
        }
        testIdPrefix="builder-options"
        errors={errors}
      />
      {rootError ? (
        <p className={styles.fieldError} role="alert">
          {rootError}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The inspector for the selected widget (R4.4, R4.6, R4.7): its title, the query builder over the
 * tenant's semantic catalog, the options form generated from its type's options schema, where it
 * sits, and remove. Every committed change replaces the widget in the document as one undo step.
 */
export function Inspector({
  document,
  selectedIndex,
  widget,
  definition,
  onChangeDocument,
  onRemove,
  catalog,
  preview,
}: InspectorProps) {
  const commitWidget = (next: Widget) =>
    onChangeDocument(replaceWidget(document, selectedIndex, next));
  const commitOptions = (options: Options): Options => {
    commitWidget({ ...widget, options });
    return options;
  };

  return (
    <div className={styles.inspector} data-testid="builder-widget-inspector">
      <h2>{definition?.name ?? widget.type}</h2>
      {definition?.description ? <p className={styles.hint}>{definition.description}</p> : null}
      {definition ? (
        <InspectorBody
          key={selectedIndex}
          definition={definition}
          widget={widget}
          commitWidget={commitWidget}
          commitOptions={commitOptions}
          catalog={catalog}
          preview={preview}
        />
      ) : (
        <p className={styles.fieldError} role="alert">
          The widget type &quot;{widget.type}&quot; is not registered. Remove the widget or fix its
          type in the JSON view.
        </p>
      )}
      <dl className={styles.dl}>
        <dt>Column</dt>
        <dd>{widget.x + 1}</dd>
        <dt>Row</dt>
        <dd>{widget.y + 1}</dd>
        <dt>Size</dt>
        <dd>
          {widget.w} by {widget.h} cells
        </dd>
      </dl>
      <button
        type="button"
        className={styles.toolButton}
        data-testid="builder-remove"
        onClick={onRemove}
      >
        Remove widget
      </button>
    </div>
  );
}

function InspectorBody({
  definition,
  widget,
  commitWidget,
  commitOptions,
  catalog,
  preview,
}: {
  definition: WidgetTypeDefinition;
  widget: Widget;
  commitWidget: (next: Widget) => void;
  commitOptions: (options: Options) => Options;
  catalog: InspectorProps['catalog'];
  preview: InspectorProps['preview'];
}) {
  const fields = useOptionFields(definition);
  const hasTitle = fields.some((f) => f.name === TITLE_OPTION && f.kind === 'string');
  const rest = fields.filter((f) => !(hasTitle && f.name === TITLE_OPTION));
  return (
    <>
      {hasTitle ? <TitleField options={widget.options} onCommit={commitOptions} /> : null}
      {definition.querySpec.query !== 'none' ? (
        <section aria-labelledby="builder-query-heading">
          <h3 id="builder-query-heading" className={styles.subheading}>
            Query
          </h3>
          {catalog.status === 'ready' ? (
            <QueryBuilder
              catalog={catalog.catalog}
              spec={definition.querySpec}
              query={widget.query}
              onCommit={(query) => commitWidget(withQuery(widget, query))}
              preview={preview}
            />
          ) : catalog.status === 'loading' ? (
            <p className={styles.hint} role="status">
              Loading the metrics and dimensions…
            </p>
          ) : (
            <p className={styles.fieldError} role="alert" data-testid="builder-catalog-error">
              {catalog.message}
            </p>
          )}
        </section>
      ) : null}
      <section aria-labelledby="builder-options-heading">
        <h3 id="builder-options-heading" className={styles.subheading}>
          Options
        </h3>
        <OptionsForm
          definition={definition}
          fields={rest}
          options={widget.options}
          onCommit={commitOptions}
        />
      </section>
    </>
  );
}
