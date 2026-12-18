import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { InvariantError, ValidationError } from './errors';

/**
 * Secrets at rest (Spec 02, R2.6; docs/ARCHITECTURE.md "Security"). Data source credentials are
 * encrypted with AES-256-GCM under the platform master key before they reach the database, and
 * decrypted only where a run needs them. Tokens are self-describing so a later key version or
 * per-tenant data key (T2.12) can be introduced without touching stored rows:
 *
 *   enc:v1:<iv>:<tag>:<ciphertext>   (each part base64url)
 */
export const SECRET_TOKEN_PREFIX = 'enc:v1:';
/** What a read returns in place of a secret. A client sending it back means "keep the stored value". */
export const MASKED = '••••••••';

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const TOKEN = /^enc:v1:([A-Za-z0-9_-]+):([A-Za-z0-9_-]+):([A-Za-z0-9_-]*)$/;

export class SecretBox {
  private constructor(private readonly key: Buffer) {}

  /** A box over raw key bytes. Prefer `fromEnv()` in hosts; this is for tests and key tooling. */
  static fromKey(key: Uint8Array): SecretBox {
    if (key.byteLength !== KEY_BYTES)
      throw new InvariantError(`SecretBox key must be ${KEY_BYTES} bytes, got ${key.byteLength}`);
    return new SecretBox(Buffer.from(key));
  }

  /** The master key from `TESSERA_MASTER_KEY`: 32 random bytes, base64 (standard or url-safe). */
  static fromEnv(env: NodeJS.ProcessEnv = process.env): SecretBox {
    const raw = env['TESSERA_MASTER_KEY'];
    if (!raw || raw.trim().length === 0)
      throw new InvariantError('TESSERA_MASTER_KEY is required (32 random bytes, base64)');
    const key = Buffer.from(raw.trim(), 'base64');
    if (key.byteLength !== KEY_BYTES)
      throw new InvariantError(
        `TESSERA_MASTER_KEY must decode to ${KEY_BYTES} bytes, got ${key.byteLength}`,
      );
    return new SecretBox(key);
  }

  encrypt(plaintext: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${SECRET_TOKEN_PREFIX}${b64url(iv)}:${b64url(tag)}:${b64url(ciphertext)}`;
  }

  /** Throws ValidationError for a malformed token, a tampered token or a token from another key. */
  decrypt(token: string): string {
    const match = TOKEN.exec(token);
    if (!match) throw new ValidationError('Not an encrypted secret token');
    const [, ivPart, tagPart, bodyPart] = match;
    const iv = Buffer.from(ivPart ?? '', 'base64url');
    const tag = Buffer.from(tagPart ?? '', 'base64url');
    if (iv.byteLength !== IV_BYTES || tag.byteLength !== TAG_BYTES)
      throw new ValidationError('Encrypted secret token is malformed');
    const decipher = createDecipheriv('aes-256-gcm', this.key, iv);
    decipher.setAuthTag(tag);
    try {
      return Buffer.concat([
        decipher.update(Buffer.from(bodyPart ?? '', 'base64url')),
        decipher.final(),
      ]).toString('utf8');
    } catch {
      // Never attach the cause: it could carry key material or the ciphertext into a log.
      throw new ValidationError('Encrypted secret could not be decrypted (tampered or wrong key)');
    }
  }

  isEncrypted(value: unknown): value is string {
    return typeof value === 'string' && TOKEN.test(value);
  }
}

function b64url(bytes: Buffer): string {
  return bytes.toString('base64url');
}

type Doc = Record<string, unknown>;

function isDoc(value: unknown): value is Doc {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Read a dotted path; `undefined` when any segment is missing. */
export function getPath(doc: unknown, path: string): unknown {
  let current: unknown = doc;
  for (const segment of path.split('.')) {
    if (!isDoc(current)) return undefined;
    current = current[segment];
  }
  return current;
}

/** A copy of `doc` with the value at the dotted path replaced; a missing path is left alone. */
export function setPath<T>(doc: T, path: string, value: unknown): T {
  return mapPath(doc, path, () => value) as T;
}

/** Return a copy of `doc` with the dotted path replaced by `fn(current)`; a missing path is left alone. */
function mapPath(doc: unknown, path: string, fn: (current: unknown) => unknown): unknown {
  const segments = path.split('.');
  const visit = (node: unknown, depth: number): unknown => {
    if (!isDoc(node)) return node;
    const segment = segments[depth];
    if (segment === undefined || !(segment in node)) return node;
    const child = node[segment];
    const next = depth === segments.length - 1 ? fn(child) : visit(child, depth + 1);
    return next === child ? node : { ...node, [segment]: next };
  };
  return visit(doc, 0);
}

/**
 * Encrypt the string values at the given dotted paths. Values already encrypted are left as they
 * are, so a document can pass through twice safely; non-string values are left untouched.
 */
export function encryptFields<T>(doc: T, paths: readonly string[], box: SecretBox): T {
  let result: unknown = doc;
  for (const path of paths) {
    result = mapPath(result, path, (v) =>
      typeof v === 'string' && v.length > 0 && !box.isEncrypted(v) ? box.encrypt(v) : v,
    );
  }
  return result as T;
}

/** Decrypt the tokens at the given paths. Values that are not tokens are left untouched. */
export function decryptFields<T>(doc: T, paths: readonly string[], box: SecretBox): T {
  let result: unknown = doc;
  for (const path of paths) {
    result = mapPath(result, path, (v) => (box.isEncrypted(v) ? box.decrypt(v) : v));
  }
  return result as T;
}

/** Replace every present, non-empty value at the given paths with `MASKED`. */
export function maskFields<T>(doc: T, paths: readonly string[]): T {
  let result: unknown = doc;
  for (const path of paths) {
    result = mapPath(result, path, (v) => (v === undefined || v === null || v === '' ? v : MASKED));
  }
  return result as T;
}

/**
 * When a client edits a document it received masked and sends the mask back unchanged, keep the
 * stored (encrypted) value at that path. Any other value is a new secret and is kept as sent.
 */
export function restoreMaskedFields<T>(incoming: T, stored: unknown, paths: readonly string[]): T {
  let result: unknown = incoming;
  for (const path of paths) {
    result = mapPath(result, path, (v) => (v === MASKED ? getPath(stored, path) : v));
  }
  return result as T;
}
