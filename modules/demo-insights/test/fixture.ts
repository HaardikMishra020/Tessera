import { buildModel, type SemanticModelDefinition } from '@tessera/semantic';

/**
 * A semantic model shaped like the demo tenant's (packages/db/src/demo/documents.ts): the
 * transaction archetype with a money `amount` that carries its own currency, a plain-date time
 * field, and the metrics and dimensions the `variance` page names.
 */
export const TRANSACTION_TYPE_ID = '33333333-3333-4333-8333-333333333333';
export const PARTY_TYPE_ID = '44444444-4444-4444-8444-444444444444';

export const demoLikeDefinition: SemanticModelDefinition = {
  entityTypes: [
    {
      id: TRANSACTION_TYPE_ID,
      key: 'transaction',
      name: 'Transaction',
      timeField: 'occurred_at',
      fields: [
        { key: 'reference', name: 'Reference', type: 'text' },
        { key: 'occurred_at', name: 'Date', type: 'date' },
        { key: 'amount', name: 'Amount', type: 'money' },
        { key: 'counterparty', name: 'Counterparty', type: 'reference', referenceTo: 'party' },
        { key: 'category', name: 'Category', type: 'category' },
      ],
    },
    {
      id: PARTY_TYPE_ID,
      key: 'party',
      name: 'Party',
      fields: [
        { key: 'name', name: 'Name', type: 'text' },
        { key: 'region', name: 'Region', type: 'category' },
      ],
    },
  ],
  dimensions: [
    { key: 'transaction.category', name: 'Category', entityType: 'transaction', field: 'category' },
    {
      key: 'transaction.occurred_at',
      name: 'Date',
      entityType: 'transaction',
      field: 'occurred_at',
    },
    {
      key: 'transaction.counterparty',
      name: 'Counterparty',
      entityType: 'transaction',
      field: 'counterparty',
    },
    { key: 'party.region', name: 'Region', entityType: 'party', field: 'region' },
  ],
  metrics: [
    {
      key: 'total_amount',
      name: 'Total amount',
      entityType: 'transaction',
      aggregation: 'sum',
      field: 'amount',
      format: { kind: 'money', currency: 'GBP' },
    },
    {
      key: 'record_count',
      name: 'Records',
      entityType: 'transaction',
      aggregation: 'count',
      format: { kind: 'number', decimals: 0 },
    },
  ],
  relations: [{ fromEntity: 'transaction', field: 'counterparty', toEntity: 'party' }],
};

export const demoLikeModel = buildModel(demoLikeDefinition);
