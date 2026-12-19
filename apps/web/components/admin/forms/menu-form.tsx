'use client';

import {
  hasDeeperItems,
  recordsOf,
  stringOf,
  type MenuDraft,
  type MenuItemDraft,
  type PickerOption,
} from '@/lib/admin/config-object-forms';
import { errorAt, moveItem, removeItem, replaceItem, withOptional } from '@/lib/admin/forms';
import type { DocumentFormProps } from './document-editor';
import formStyles from './forms.module.css';
import { FieldError, ListItem, SelectInput, TextInput } from './inputs';

export interface MenuFormProps extends DocumentFormProps<MenuDraft> {
  /** The tenant's pages, for the page dropdown of each item. */
  pages: readonly PickerOption[];
  /** True on the edit screen: the key names the object and cannot change. */
  keyReadOnly?: boolean;
}

/** The inputs one menu item has, at either level. */
function ItemInputs({
  item,
  path,
  testId,
  pages,
  errors,
  onChange,
}: {
  item: MenuItemDraft;
  path: string;
  testId: string;
  pages: readonly PickerOption[];
  errors: Readonly<Record<string, string>>;
  onChange: (next: MenuItemDraft) => void;
}) {
  return (
    <div className={formStyles.row}>
      <TextInput
        label="Label"
        value={stringOf(item.label)}
        onChange={(label) => onChange({ ...item, label })}
        error={errors[`${path}.label`]}
        testId={`${testId}-label`}
      />
      <SelectInput
        label="Page"
        value={stringOf(item.pageKey)}
        onChange={(pageKey) => onChange(withOptional(item, 'pageKey', pageKey))}
        options={pages}
        emptyLabel="No page (a heading)"
        error={errors[`${path}.pageKey`]}
        testId={`${testId}-page`}
      />
      <TextInput
        label="Permission (optional)"
        value={stringOf(item.permission)}
        onChange={(permission) => onChange(withOptional(item, 'permission', permission.trim()))}
        placeholder="pages.view"
        error={errors[`${path}.permission`]}
        testId={`${testId}-permission`}
      />
      <TextInput
        label="Icon (optional)"
        value={stringOf(item.icon)}
        onChange={(icon) => onChange(withOptional(item, 'icon', icon))}
        error={errors[`${path}.icon`]}
        testId={`${testId}-icon`}
      />
    </div>
  );
}

/**
 * The menu form (Spec 09, R9.14): the key and a list of items, each with a label, a page from the
 * tenant's pages, an optional permission and icon, and one level of child items. Deeper levels
 * that came from the JSON tab are kept as they are and edited there.
 */
export function MenuForm({ value, onChange, errors, pages, keyReadOnly = false }: MenuFormProps) {
  const items = recordsOf<MenuItemDraft>(value.items);
  const setItems = (next: MenuItemDraft[]) => onChange({ ...value, items: next });

  return (
    <>
      <TextInput
        label="Key"
        value={stringOf(value.key)}
        onChange={(key) => onChange({ ...value, key })}
        readOnly={keyReadOnly}
        error={errors['key']}
        hint={
          keyReadOnly ? 'The key names the menu and cannot change.' : 'Lower case, such as main.'
        }
        testId="menu-key"
      />
      <fieldset className={formStyles.fieldset}>
        <legend>Items</legend>
        <FieldError message={errors['items']} testId="menu-items-error" />
        {items.length === 0 ? <p className={formStyles.hint}>No items yet.</p> : null}
        {items.map((item, i) => {
          const path = `items.${i}`;
          const testId = `menu-item-${i}`;
          const children = recordsOf<MenuItemDraft>(item.children);
          const setChildren = (next: MenuItemDraft[]) =>
            setItems(
              replaceItem(items, i, withOptional(item, 'children', next.length ? next : undefined)),
            );
          return (
            <ListItem
              key={i}
              title={`Item ${i + 1}${stringOf(item.label) ? `: ${stringOf(item.label)}` : ''}`}
              index={i}
              count={items.length}
              onMove={(to) => setItems(moveItem(items, i, to))}
              onRemove={() => setItems(removeItem(items, i))}
              testId={testId}
            >
              <ItemInputs
                item={item}
                path={path}
                testId={testId}
                pages={pages}
                errors={errors}
                onChange={(next) => setItems(replaceItem(items, i, next))}
              />
              <fieldset className={formStyles.fieldset}>
                <legend>Child items</legend>
                <FieldError message={errors[`${path}.children`]} />
                {hasDeeperItems(item) ? (
                  <p className={formStyles.hint}>
                    Some child items have items of their own. They are kept; edit them in the JSON
                    tab.
                  </p>
                ) : null}
                {children.map((child, c) => {
                  const childTitle = `Item ${i + 1}.${c + 1}${stringOf(child.label) ? `: ${stringOf(child.label)}` : ''}`;
                  return (
                    <ListItem
                      key={c}
                      title={childTitle}
                      index={c}
                      count={children.length}
                      onMove={(to) => setChildren(moveItem(children, c, to))}
                      onRemove={() => setChildren(removeItem(children, c))}
                      testId={`${testId}-child-${c}`}
                    >
                      <ItemInputs
                        item={child}
                        path={`${path}.children.${c}`}
                        testId={`${testId}-child-${c}`}
                        pages={pages}
                        errors={errors}
                        onChange={(next) => setChildren(replaceItem(children, c, next))}
                      />
                      {errorAt(errors, `${path}.children.${c}.children`, true) ? (
                        <FieldError
                          message={errorAt(errors, `${path}.children.${c}.children`, true)}
                        />
                      ) : null}
                    </ListItem>
                  );
                })}
                <div>
                  <button
                    type="button"
                    className={formStyles.small}
                    onClick={() => setChildren([...children, { label: '' }])}
                    data-testid={`${testId}-add-child`}
                  >
                    Add a child item
                  </button>
                </div>
              </fieldset>
            </ListItem>
          );
        })}
        <div>
          <button
            type="button"
            className={formStyles.small}
            onClick={() => setItems([...items, { label: '' }])}
            data-testid="menu-add-item"
          >
            Add an item
          </button>
        </div>
      </fieldset>
    </>
  );
}
