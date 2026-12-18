import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { InvariantError, ValidationError } from '../src/errors';
import {
  decryptFields,
  encryptFields,
  getPath,
  MASKED,
  maskFields,
  restoreMaskedFields,
  SecretBox,
  setPath,
} from '../src/secrets';

const key = randomBytes(32).toString('base64');
const box = SecretBox.fromEnv({ TESSERA_MASTER_KEY: key });

describe('SecretBox (R2.6)', () => {
  it('reads the master key from the environment and refuses a missing or short key', () => {
    expect(() => SecretBox.fromEnv({})).toThrow(InvariantError);
    expect(() => SecretBox.fromEnv({ TESSERA_MASTER_KEY: '' })).toThrow(/required/);
    expect(() =>
      SecretBox.fromEnv({ TESSERA_MASTER_KEY: randomBytes(16).toString('base64') }),
    ).toThrow(/32 bytes/);
    expect(() => SecretBox.fromKey(randomBytes(31))).toThrow(InvariantError);
    expect(
      SecretBox.fromEnv({ TESSERA_MASTER_KEY: randomBytes(32).toString('base64url') }),
    ).toBeInstanceOf(SecretBox);
  });

  it('round-trips text through a self-describing token with a fresh iv each time', () => {
    const token = box.encrypt('hunter2');
    expect(token).toMatch(/^enc:v1:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/);
    expect(box.isEncrypted(token)).toBe(true);
    expect(box.isEncrypted('hunter2')).toBe(false);
    expect(box.isEncrypted(42)).toBe(false);
    expect(box.decrypt(token)).toBe('hunter2');
    expect(box.encrypt('hunter2')).not.toBe(token);
    expect(box.decrypt(box.encrypt(''))).toBe('');
    expect(box.decrypt(box.encrypt('ünïcödé ✓'))).toBe('ünïcödé ✓');
  });

  it('detects a modified tag or ciphertext', () => {
    const token = box.encrypt('hunter2');
    const [prefix, version, iv, tag, body] = token.split(':');
    // Flip the first character: every bit of it is significant, unlike the padding bits of the last.
    const flip = (s: string): string => `${s.startsWith('A') ? 'B' : 'A'}${s.slice(1)}`;
    expect(() => box.decrypt([prefix, version, iv, flip(tag ?? ''), body].join(':'))).toThrow(
      ValidationError,
    );
    expect(() => box.decrypt([prefix, version, iv, tag, flip(body ?? '')].join(':'))).toThrow(
      /tampered or wrong key/,
    );
  });

  it('refuses a token from another key and a malformed token', () => {
    const other = SecretBox.fromKey(randomBytes(32));
    expect(() => other.decrypt(box.encrypt('hunter2'))).toThrow(/tampered or wrong key/);
    expect(() => box.decrypt('hunter2')).toThrow(/Not an encrypted secret token/);
    expect(() => box.decrypt('enc:v1:AAAA:BBBB:CCCC')).toThrow(/malformed/);
  });
});

describe('field helpers over dotted paths', () => {
  const doc = {
    url: 'https://example.test',
    auth: { kind: 'bearer', token: 'secret-token' },
    nested: { deeper: { password: 'pw' } },
    count: 3,
  };
  const paths = ['auth.token', 'nested.deeper.password', 'missing.path', 'count'];

  it('encrypts and decrypts only the string values at the paths and tolerates missing paths', () => {
    const encrypted = encryptFields(doc, paths, box);
    expect(box.isEncrypted(encrypted.auth.token)).toBe(true);
    expect(box.isEncrypted(encrypted.nested.deeper.password)).toBe(true);
    expect(encrypted.url).toBe(doc.url);
    expect(encrypted.count).toBe(3);
    expect('missing' in encrypted).toBe(false);
    // Idempotent: a second pass does not double-encrypt.
    expect(encryptFields(encrypted, paths, box)).toEqual(encrypted);
    expect(decryptFields(encrypted, paths, box)).toEqual(doc);
    // The input is not mutated.
    expect(doc.auth.token).toBe('secret-token');
  });

  it('masks present values and leaves empty ones alone', () => {
    const masked = maskFields({ ...doc, auth: { kind: 'bearer', token: '' } }, paths);
    expect(masked.auth.token).toBe('');
    expect(masked.nested.deeper.password).toBe(MASKED);
    expect(masked.count).toBe(MASKED);
    expect(maskFields(doc, ['auth.token']).auth.token).toBe(MASKED);
  });

  it('restores the stored value when the mask is sent back, and keeps a new value', () => {
    const stored = encryptFields(doc, ['auth.token'], box);
    const edited = { ...doc, url: 'https://other.test', auth: { kind: 'bearer', token: MASKED } };
    const restored = restoreMaskedFields(edited, stored, ['auth.token']);
    expect(restored.auth.token).toBe(stored.auth.token);
    expect(restored.url).toBe('https://other.test');
    const replaced = restoreMaskedFields(
      { ...edited, auth: { kind: 'bearer', token: 'new-token' } },
      stored,
      ['auth.token'],
    );
    expect(replaced.auth.token).toBe('new-token');
  });

  it('setPath replaces a present path without mutating and leaves a missing path alone', () => {
    const next = setPath(doc, 'auth.token', 'other');
    expect(next.auth.token).toBe('other');
    expect(doc.auth.token).toBe('secret-token');
    expect(setPath(doc, 'missing.path', 'x')).toBe(doc);
  });

  it('getPath reads nested values and returns undefined through non-objects', () => {
    expect(getPath(doc, 'nested.deeper.password')).toBe('pw');
    expect(getPath(doc, 'url.length')).toBeUndefined();
    expect(getPath(null, 'a')).toBeUndefined();
  });
});
