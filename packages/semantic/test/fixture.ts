import { buildModel, type SemanticModelDefinition } from '../src';

/** Two entity types: an activity with a reference to a party. Generic words only (lint deny-list). */
export const ACTIVITY_TYPE_ID = '11111111-1111-4111-8111-111111111111';
export const PARTY_TYPE_ID = '22222222-2222-4222-8222-222222222222';

export const definition: SemanticModelDefinition = {
  entityTypes: [
    {
      id: ACTIVITY_TYPE_ID,
      key: 'activity',
      name: 'Activity',
      timeField: 'occurred_at',
      readPermission: 'records.read.activity',
      fields: [
        { key: 'occurred_at', name: 'Occurred at', type: 'timestamp' },
        { key: 'due_on', name: 'Due on', type: 'date' },
        { key: 'amount', name: 'Amount', type: 'money', currency: 'EUR' },
        { key: 'weight', name: 'Weight', type: 'quantity', unit: 'kg' },
        { key: 'items', name: 'Items', type: 'integer' },
        { key: 'rate', name: 'Rate', type: 'decimal' },
        { key: 'note', name: 'Note', type: 'text' },
        { key: 'category', name: 'Category', type: 'category' },
        { key: 'flagged', name: 'Flagged', type: 'boolean' },
        { key: 'counterparty', name: 'Counterparty', type: 'reference', referenceTo: 'party' },
        { key: 'place', name: 'Place', type: 'location' },
        { key: 'scan', name: 'Scan', type: 'attachment' },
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
    { key: 'activity.category', name: 'Category', entityType: 'activity', field: 'category' },
    {
      key: 'activity.occurred_at',
      name: 'Occurred at',
      entityType: 'activity',
      field: 'occurred_at',
    },
    { key: 'activity.due_on', name: 'Due on', entityType: 'activity', field: 'due_on' },
    { key: 'activity.flagged', name: 'Flagged', entityType: 'activity', field: 'flagged' },
    { key: 'activity.note', name: 'Note', entityType: 'activity', field: 'note' },
    { key: 'activity.items', name: 'Items', entityType: 'activity', field: 'items' },
    {
      key: 'activity.counterparty',
      name: 'Counterparty',
      entityType: 'activity',
      field: 'counterparty',
    },
    { key: 'party.region', name: 'Region', entityType: 'party', field: 'region' },
    { key: 'party.name', name: 'Party name', entityType: 'party', field: 'name' },
  ],
  metrics: [
    {
      key: 'total_amount',
      name: 'Total amount',
      entityType: 'activity',
      aggregation: 'sum',
      field: 'amount',
      format: { kind: 'money', currency: 'EUR', decimals: 2 },
    },
    { key: 'activity_count', name: 'Activities', entityType: 'activity', aggregation: 'count' },
    {
      key: 'party_count',
      name: 'Parties',
      entityType: 'activity',
      aggregation: 'count_distinct',
      field: 'counterparty',
    },
    {
      key: 'avg_items',
      name: 'Average items',
      entityType: 'activity',
      aggregation: 'avg',
      field: 'items',
    },
    {
      key: 'min_rate',
      name: 'Lowest rate',
      entityType: 'activity',
      aggregation: 'min',
      field: 'rate',
    },
    {
      key: 'max_weight',
      name: 'Heaviest',
      entityType: 'activity',
      aggregation: 'max',
      field: 'weight',
    },
    {
      key: 'flagged_amount',
      name: 'Flagged amount',
      entityType: 'activity',
      aggregation: 'sum',
      field: 'amount',
      filters: [{ ref: 'activity.flagged', op: 'eq', value: true }],
    },
    {
      key: 'avg_amount',
      name: 'Average amount',
      formula: 'total_amount / activity_count',
      format: { kind: 'money', currency: 'EUR' },
    },
    {
      key: 'flagged_share',
      name: 'Flagged share',
      formula: '(flagged_amount / total_amount) * 100',
      format: { kind: 'percent', decimals: 1 },
    },
  ],
  relations: [{ fromEntity: 'activity', field: 'counterparty', toEntity: 'party' }],
};

export const model = buildModel(definition);
