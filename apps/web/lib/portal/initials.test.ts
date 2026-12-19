import { describe, expect, it } from 'vitest';
import { nameInitials } from './initials';

describe('nameInitials', () => {
  it('takes the first letter of the first two words', () => {
    expect(nameInitials('Northwind Civil Works')).toBe('NC');
  });

  it('takes two letters of a one-word name', () => {
    expect(nameInitials('tessera')).toBe('TE');
  });

  it('ignores punctuation and extra spaces', () => {
    expect(nameInitials('  (Acme)  & partners ')).toBe('AP');
  });

  it('keeps letters outside ASCII whole', () => {
    expect(nameInitials('Ōsaka éclair')).toBe('ŌÉ');
  });

  it('falls back to a question mark for an empty name', () => {
    expect(nameInitials('   ')).toBe('?');
  });
});
