'use client';

import {
  newRateRow,
  recordsOf,
  stringOf,
  todayIso,
  type FxRateDraft,
  type FxRatesDraft,
} from '@/lib/admin/config-object-forms';
import { removeItem, replaceItem } from '@/lib/admin/forms';
import styles from '../admin.module.css';
import type { DocumentFormProps } from './document-editor';
import formStyles from './forms.module.css';
import { FieldError, TextInput } from './inputs';

export interface FxRatesFormProps extends DocumentFormProps<FxRatesDraft> {
  /** True on the edit screen: the key names the object and cannot change. */
  keyReadOnly?: boolean;
}

/**
 * The FX rate table form (Spec 09, R9.16): key, name and base currency, and a table of rates
 * (currency, valid from, rate) with rows that can be added and removed. A rate stays a decimal
 * string, as the schema keeps it, so it never passes through a float.
 */
export function FxRatesForm({ value, onChange, errors, keyReadOnly = false }: FxRatesFormProps) {
  const rates = recordsOf<FxRateDraft>(value.rates);
  const setRates = (next: FxRateDraft[]) => onChange({ ...value, rates: next });
  const setRate = (i: number, next: FxRateDraft) => setRates(replaceItem(rates, i, next));

  return (
    <>
      <div className={formStyles.row}>
        <TextInput
          label="Key"
          value={stringOf(value.key)}
          onChange={(key) => onChange({ ...value, key })}
          readOnly={keyReadOnly}
          error={errors['key']}
          hint={keyReadOnly ? 'The key names the table and cannot change.' : undefined}
          testId="fx-key"
        />
        <TextInput
          label="Name"
          value={stringOf(value.name)}
          onChange={(name) => onChange({ ...value, name })}
          error={errors['name']}
          testId="fx-name"
        />
        <TextInput
          label="Base currency"
          value={stringOf(value.baseCurrency)}
          onChange={(baseCurrency) =>
            onChange({ ...value, baseCurrency: baseCurrency.toUpperCase() })
          }
          placeholder="GBP"
          hint="ISO code. The base currency converts at 1 and takes no rate."
          error={errors['baseCurrency']}
          testId="fx-base-currency"
        />
      </div>
      <fieldset className={formStyles.fieldset}>
        <legend>Rates</legend>
        <p className={formStyles.hint}>
          One unit of the currency is worth the rate in the base currency, from the valid-from date
          until the next rate of the same currency.
        </p>
        <FieldError message={errors['rates']} testId="fx-rates-error" />
        <table className={styles.table} data-testid="fx-rates">
          <thead>
            <tr>
              <th scope="col">Currency</th>
              <th scope="col">Valid from</th>
              <th scope="col">Rate</th>
              <th scope="col">
                <span className={formStyles.hint}>Row</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rates.map((rate, i) => {
              const path = `rates.${i}`;
              const testId = `fx-rate-${i}`;
              return (
                <tr key={i} data-testid={testId}>
                  <td>
                    <input
                      type="text"
                      aria-label={`Currency, row ${i + 1}`}
                      value={stringOf(rate.currency) ?? ''}
                      onChange={(e) =>
                        setRate(i, { ...rate, currency: e.target.value.toUpperCase() })
                      }
                      placeholder="EUR"
                      size={5}
                      aria-invalid={errors[`${path}.currency`] ? true : undefined}
                      data-testid={`${testId}-currency`}
                    />
                    <FieldError
                      message={errors[`${path}.currency`]}
                      testId={`${testId}-currency-error`}
                    />
                  </td>
                  <td>
                    <input
                      type="date"
                      aria-label={`Valid from, row ${i + 1}`}
                      value={stringOf(rate.validFrom) ?? ''}
                      onChange={(e) => setRate(i, { ...rate, validFrom: e.target.value })}
                      aria-invalid={errors[`${path}.validFrom`] ? true : undefined}
                      data-testid={`${testId}-valid-from`}
                    />
                    <FieldError
                      message={errors[`${path}.validFrom`]}
                      testId={`${testId}-valid-from-error`}
                    />
                  </td>
                  <td>
                    <input
                      type="text"
                      inputMode="decimal"
                      aria-label={`Rate, row ${i + 1}`}
                      value={stringOf(rate.rate) ?? ''}
                      onChange={(e) => setRate(i, { ...rate, rate: e.target.value.trim() })}
                      placeholder="0.8571"
                      aria-invalid={errors[`${path}.rate`] ? true : undefined}
                      data-testid={`${testId}-rate`}
                    />
                    <FieldError message={errors[`${path}.rate`]} testId={`${testId}-rate-error`} />
                  </td>
                  <td>
                    <button
                      type="button"
                      className={formStyles.small}
                      onClick={() => setRates(removeItem(rates, i))}
                      aria-label={`Remove rate row ${i + 1}`}
                      data-testid={`${testId}-remove`}
                    >
                      Remove
                    </button>
                  </td>
                </tr>
              );
            })}
            {rates.length === 0 ? (
              <tr>
                <td colSpan={4}>No rates yet. A table needs at least one.</td>
              </tr>
            ) : null}
          </tbody>
        </table>
        <div>
          <button
            type="button"
            className={formStyles.small}
            onClick={() => setRates([...rates, newRateRow(rates, todayIso())])}
            data-testid="fx-add-rate"
          >
            Add a rate
          </button>
        </div>
      </fieldset>
    </>
  );
}
