import { buildModel, type CurrencyOptions, type SemanticModelDefinition } from '../src';
import { definition } from './fixture';

/**
 * The shared fixture plus money fields whose values carry their own currency (no fixed
 * `currency` on the field), for the currency-aware aggregation tests (Spec 02, R2.22 and R2.23).
 * `activity.charge` and `activity.fee` vary per record; `party.balance` lives on a type without a
 * time field.
 */
const activity = definition.entityTypes.find((t) => t.key === 'activity');
const party = definition.entityTypes.find((t) => t.key === 'party');
if (!activity || !party) throw new Error('fixture: activity and party expected');

export const currencyDefinition: SemanticModelDefinition = {
  ...definition,
  entityTypes: [
    {
      ...activity,
      fields: [
        ...activity.fields,
        { key: 'charge', name: 'Charge', type: 'money' },
        { key: 'fee', name: 'Fee', type: 'money' },
      ],
    },
    { ...party, fields: [...party.fields, { key: 'balance', name: 'Balance', type: 'money' }] },
  ],
  metrics: [
    ...definition.metrics,
    {
      key: 'total_charge',
      name: 'Total charge',
      entityType: 'activity',
      aggregation: 'sum',
      field: 'charge',
      format: { kind: 'money', currency: 'GBP' },
    },
    {
      key: 'flagged_charge',
      name: 'Flagged charge',
      entityType: 'activity',
      aggregation: 'sum',
      field: 'charge',
      filters: [{ ref: 'activity.flagged', op: 'eq', value: true }],
    },
    {
      key: 'largest_charge',
      name: 'Largest charge',
      entityType: 'activity',
      aggregation: 'max',
      field: 'charge',
    },
    {
      key: 'charged_count',
      name: 'Charged activities',
      entityType: 'activity',
      aggregation: 'count',
      field: 'charge',
    },
    {
      key: 'average_charge',
      name: 'Average charge',
      formula: 'total_charge / activity_count',
      format: { kind: 'money', decimals: 2 },
    },
    {
      key: 'total_fee',
      name: 'Total fee',
      entityType: 'activity',
      aggregation: 'sum',
      field: 'fee',
    },
    {
      key: 'total_balance',
      name: 'Total balance',
      entityType: 'party',
      aggregation: 'sum',
      field: 'balance',
    },
  ],
};

export const currencyModel = buildModel(currencyDefinition);

/** GBP base; EUR from January 2026 with a February change; USD only from March 2026. */
export const RATES: CurrencyOptions['rates'] = {
  baseCurrency: 'GBP',
  rates: [
    { currency: 'EUR', validFrom: '2026-01-01', rate: '0.85' },
    { currency: 'EUR', validFrom: '2026-02-01', rate: '0.80' },
    { currency: 'USD', validFrom: '2026-03-01', rate: '0.75' },
  ],
};

export const CONVERT_TO_GBP: CurrencyOptions = { reportingCurrency: 'GBP', rates: RATES };
