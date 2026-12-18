import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  ConnectorRegistryError,
  createConnectorRegistry,
  DEFAULT_STREAM,
  fetchedRecord,
  type ConnectorDefinition,
} from '../src';

function definition(key: string): ConnectorDefinition<{ url: string }> {
  return {
    key,
    name: key,
    description: 'test connector',
    configSchema: z.object({ url: z.string().url() }),
    secretFields: [],
    test: async () => ({ ok: true, message: 'reachable' }),
    async *fetch() {
      yield { records: [fetchedRecord({ a: 1 }, '1')], checkpoint: null, done: true };
    },
  };
}

describe('ConnectorRegistry (R2.2)', () => {
  it('registers, lists sorted and resolves definitions', async () => {
    const registry = createConnectorRegistry();
    registry.registerAll([definition('rest_api'), definition('google_sheets')]);
    expect(registry.list().map((d) => d.key)).toEqual(['google_sheets', 'rest_api']);
    expect(registry.has('rest_api')).toBe(true);
    const pages = [];
    for await (const page of registry
      .get('rest_api')
      .fetch({ url: 'https://x' }, DEFAULT_STREAM, null))
      pages.push(page);
    expect(pages[0]?.records[0]?.externalId).toBe('1');
    expect(pages[0]?.done).toBe(true);
  });

  it('rejects unknown, duplicate and badly named keys with typed errors', () => {
    const registry = createConnectorRegistry();
    registry.register(definition('rest_api'));
    expect(() => registry.register(definition('rest_api'))).toThrow(ConnectorRegistryError);
    expect(() => registry.register(definition('Rest-API'))).toThrowError(
      expect.objectContaining({ code: 'invalid_connector_key' }),
    );
    expect(() => registry.get('nope')).toThrowError(
      expect.objectContaining({ code: 'unknown_connector', key: 'nope' }),
    );
  });
});
