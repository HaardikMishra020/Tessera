import { describe, expect, it } from 'vitest';
import {
  configImportSchema,
  IMPORT_MEMBERS,
  importModeSchema,
  MAX_IMPORT_DOCUMENTS,
  MAX_IMPORT_PER_MEMBER,
} from '../src/index';

const many = (n: number): unknown[] => Array.from({ length: n }, (_, i) => ({ key: `k${i}` }));

describe('configImportSchema (Spec 09, R9.17)', () => {
  it('accepts every member, each an array of documents left unchecked', () => {
    const bundle = Object.fromEntries(IMPORT_MEMBERS.map((m) => [m, [{ key: 'example' }]]));
    const parsed = configImportSchema.parse(bundle);
    expect(Object.keys(parsed).sort()).toEqual([...IMPORT_MEMBERS].sort());
    expect(configImportSchema.parse({ pages: [42, 'text', null] })).toEqual({
      pages: [42, 'text', null],
    });
  });

  it('refuses an unknown member, naming it', () => {
    const result = configImportSchema.safeParse({ dimensions: [{}], widgets: [{}] });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]).toMatchObject({ code: 'unrecognized_keys', keys: ['widgets'] });
  });

  it('refuses a member that is not an array, and a bundle with no documents', () => {
    const notArray = configImportSchema.safeParse({ metrics: { key: 'x' } });
    expect(notArray.error?.issues[0]?.path).toEqual(['metrics']);
    expect(configImportSchema.safeParse({}).error?.issues[0]?.message).toBe(
      'the bundle holds no documents',
    );
    expect(configImportSchema.safeParse({ menus: [] }).success).toBe(false);
  });

  it(`holds at most ${MAX_IMPORT_PER_MEMBER} documents of one kind`, () => {
    expect(configImportSchema.safeParse({ dimensions: many(MAX_IMPORT_PER_MEMBER) }).success).toBe(
      true,
    );
    const over = configImportSchema.safeParse({ dimensions: many(MAX_IMPORT_PER_MEMBER + 1) });
    expect(over.error?.issues[0]).toMatchObject({
      path: ['dimensions'],
      message: `at most ${MAX_IMPORT_PER_MEMBER} documents of one kind`,
    });
  });

  it(`holds at most ${MAX_IMPORT_DOCUMENTS} documents in all`, () => {
    const full = { dimensions: many(200), metrics: many(200), pages: many(100) };
    expect(configImportSchema.safeParse(full).success).toBe(true);
    const over = configImportSchema.safeParse({ ...full, menus: many(1) });
    expect(over.error?.issues[0]?.message).toBe(
      `at most ${MAX_IMPORT_DOCUMENTS} documents in one import`,
    );
  });

  it('knows the two modes', () => {
    expect(importModeSchema.options).toEqual(['create', 'replace']);
    expect(importModeSchema.safeParse('merge').success).toBe(false);
  });
});
