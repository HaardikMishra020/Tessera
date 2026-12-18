import { archetypeSchema, type Archetype, type ArchetypeKey } from './entity-type';

/**
 * The four optional starting points (docs/ARCHITECTURE.md, "Archetypes"). Templates only: a tenant
 * copies one into an entity type and edits freely. Module manifests take over ownership of these
 * in Spec 06; until then they ship with the schemas package as data.
 */
const definitions: Record<ArchetypeKey, unknown> = {
  party: {
    key: 'party',
    name: 'Party',
    description: 'A person or organisation the tenant deals with.',
    fields: [
      { key: 'name', name: 'Name', type: 'text', required: true },
      {
        key: 'party_type',
        name: 'Type',
        type: 'category',
        options: { values: ['person', 'organisation'] },
      },
      { key: 'identifier', name: 'Identifier', type: 'text' },
      { key: 'email', name: 'Email', type: 'text' },
      { key: 'phone', name: 'Phone', type: 'text' },
      { key: 'address', name: 'Address', type: 'location' },
    ],
    naturalKey: ['identifier'],
  },
  item: {
    key: 'item',
    name: 'Item',
    description: 'Something the tenant provides, buys or tracks.',
    fields: [
      { key: 'name', name: 'Name', type: 'text', required: true },
      { key: 'code', name: 'Code', type: 'text', required: true },
      { key: 'category', name: 'Category', type: 'category' },
      { key: 'unit', name: 'Unit', type: 'text' },
    ],
    naturalKey: ['code'],
  },
  transaction: {
    key: 'transaction',
    name: 'Transaction',
    description: 'An event with a date, an amount and the parties and items involved.',
    fields: [
      { key: 'reference', name: 'Reference', type: 'text', required: true },
      { key: 'occurred_at', name: 'Date', type: 'date', required: true },
      { key: 'amount', name: 'Amount', type: 'money', required: true },
      { key: 'counterparty', name: 'Counterparty', type: 'reference', referenceTo: 'party' },
      { key: 'item', name: 'Item', type: 'reference', referenceTo: 'item' },
      { key: 'quantity', name: 'Quantity', type: 'quantity' },
      { key: 'category', name: 'Category', type: 'category' },
      { key: 'status', name: 'Status', type: 'category' },
    ],
    naturalKey: ['reference'],
    timeField: 'occurred_at',
  },
  document: {
    key: 'document',
    name: 'Document',
    description: 'A file or message received from somewhere, with its extracted text.',
    fields: [
      { key: 'title', name: 'Title', type: 'text', required: true },
      { key: 'source', name: 'Source', type: 'text' },
      { key: 'received_at', name: 'Received', type: 'timestamp' },
      { key: 'file', name: 'File', type: 'attachment' },
      { key: 'extracted_text', name: 'Extracted text', type: 'text' },
    ],
    naturalKey: ['title', 'received_at'],
    timeField: 'received_at',
  },
};

export const ARCHETYPES: Readonly<Record<ArchetypeKey, Archetype>> = Object.fromEntries(
  Object.entries(definitions).map(([k, v]) => [k, archetypeSchema.parse(v)]),
) as Record<ArchetypeKey, Archetype>;
