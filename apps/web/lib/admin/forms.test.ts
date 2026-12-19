import { describe, expect, it } from 'vitest';
import {
  errorAt,
  issuesByPath,
  moveItem,
  removeItem,
  replaceItem,
  splitList,
  withOptional,
} from './forms';

describe('issuesByPath', () => {
  it('keys issues by path, keeps the first message and skips whole-document issues', () => {
    expect(
      issuesByPath([
        { path: 'fields.1.type', message: 'Invalid option' },
        { path: 'fields.1.type', message: 'second' },
        { path: '', message: 'whole document' },
        { path: 'key', message: 'Required' },
      ]),
    ).toEqual({ 'fields.1.type': 'Invalid option', key: 'Required' });
  });
});

describe('errorAt', () => {
  const errors = { key: 'Required', 'fields.0.options.values': 'Too small' };
  it('finds an exact path', () => expect(errorAt(errors, 'key')).toBe('Required'));
  it('finds a nested path only when asked', () => {
    expect(errorAt(errors, 'fields.0')).toBeUndefined();
    expect(errorAt(errors, 'fields.0', true)).toBe('Too small');
  });
});

describe('list helpers', () => {
  it('moves, replaces and removes without changing the input', () => {
    const items = ['a', 'b', 'c'];
    expect(moveItem(items, 0, 2)).toEqual(['b', 'c', 'a']);
    expect(moveItem(items, 2, 0)).toEqual(['c', 'a', 'b']);
    expect(moveItem(items, 0, 5)).toEqual(['a', 'b', 'c']);
    expect(replaceItem(items, 1, 'x')).toEqual(['a', 'x', 'c']);
    expect(removeItem(items, 1)).toEqual(['a', 'c']);
    expect(items).toEqual(['a', 'b', 'c']);
  });
});

describe('withOptional', () => {
  it('sets a value and removes an emptied one', () => {
    expect(withOptional({ key: 'k' }, 'description', 'd')).toEqual({ key: 'k', description: 'd' });
    expect(withOptional({ key: 'k', description: 'd' }, 'description', '')).toEqual({ key: 'k' });
    expect(withOptional({ key: 'k', unit: 'kg' }, 'unit', undefined)).toEqual({ key: 'k' });
  });
});

describe('splitList', () => {
  it('splits on commas and new lines and drops blanks', () => {
    expect(splitList('pass, fail\n\n  void ,')).toEqual(['pass', 'fail', 'void']);
  });
});
