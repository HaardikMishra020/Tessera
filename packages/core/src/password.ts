import { hash, verify } from '@node-rs/argon2';

/** Argon2id with the library defaults (memory 19 MiB, 2 iterations, parallelism 1), per R1.11. */
export async function hashPassword(plain: string): Promise<string> {
  if (plain.length < 8) throw new Error('Password must be at least 8 characters');
  return hash(plain);
}

export async function verifyPassword(hashed: string, plain: string): Promise<boolean> {
  try {
    return await verify(hashed, plain);
  } catch {
    return false;
  }
}
