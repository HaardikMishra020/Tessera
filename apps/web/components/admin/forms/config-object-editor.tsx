'use client';

import type { ReactNode } from 'react';
import type {
  FilterSetDraft,
  FxRatesDraft,
  MenuDraft,
  PickerOption,
} from '@/lib/admin/config-object-forms';
import { DocumentEditor } from './document-editor';
import { FilterSetForm } from './filter-set-form';
import { FxRatesForm } from './fx-rates-form';
import { MenuForm } from './menu-form';

/** The configuration object kinds edited by form (pages keep the visual builder). */
export type FormConfigKind = 'menus' | 'filter-sets' | 'fx-rates';

export interface ConfigObjectEditorProps {
  kind: FormConfigKind;
  initialValue: unknown;
  method: 'POST' | 'PUT';
  path: string;
  nextHref?: string;
  submitLabel?: string;
  testId: string;
  /** True on the edit screen, where the key names the object. */
  keyReadOnly?: boolean;
  /** Picker data fetched by the server page (Spec 09, section 5.1). */
  pages?: readonly PickerOption[];
  dimensions?: readonly PickerOption[];
  jsonHelp?: ReactNode;
}

/**
 * The forms read the document as an object; JSON that parses to something else (an array, null)
 * shows as an empty form, and the server's schema names the problem on save.
 */
function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * A menu, filter set or FX rate table edited as a form or as JSON (Spec 09, R9.1, R9.14 to R9.16).
 * The server page passes the document and the picker data; this picks the form of the kind.
 */
export function ConfigObjectEditor({
  kind,
  initialValue,
  keyReadOnly = false,
  pages = [],
  dimensions = [],
  ...editor
}: ConfigObjectEditorProps) {
  const initial = asRecord(initialValue);
  const common = {
    method: editor.method,
    path: editor.path,
    testId: editor.testId,
    ...(editor.nextHref !== undefined ? { nextHref: editor.nextHref } : {}),
    ...(editor.submitLabel !== undefined ? { submitLabel: editor.submitLabel } : {}),
    ...(editor.jsonHelp !== undefined ? { jsonHelp: editor.jsonHelp } : {}),
  };
  if (kind === 'menus')
    return (
      <DocumentEditor<MenuDraft>
        {...common}
        initialValue={initial as MenuDraft}
        form={(props) => (
          <MenuForm
            {...props}
            value={asRecord(props.value)}
            pages={pages}
            keyReadOnly={keyReadOnly}
          />
        )}
      />
    );
  if (kind === 'filter-sets')
    return (
      <DocumentEditor<FilterSetDraft>
        {...common}
        initialValue={initial as FilterSetDraft}
        form={(props) => (
          <FilterSetForm
            {...props}
            value={asRecord(props.value)}
            dimensions={dimensions}
            keyReadOnly={keyReadOnly}
          />
        )}
      />
    );
  return (
    <DocumentEditor<FxRatesDraft>
      {...common}
      initialValue={initial as FxRatesDraft}
      form={(props) => (
        <FxRatesForm {...props} value={asRecord(props.value)} keyReadOnly={keyReadOnly} />
      )}
    />
  );
}
