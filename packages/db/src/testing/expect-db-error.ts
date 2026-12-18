/**
 * Drizzle wraps driver errors as "Failed query: ..." with the Postgres error in `cause`.
 * Resolve the message a test should match against: the deepest cause's message.
 */
export function dbErrorMessage(error: unknown): string {
  let current: unknown = error;
  let message = '';
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    message = current.message;
    current = (current as Error & { cause?: unknown }).cause;
  }
  return message;
}

/** Await `promise` and assert it rejects with a database error whose root message matches `pattern`. */
export async function expectDbError(promise: Promise<unknown>, pattern: RegExp): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (e) {
    caught = e;
  }
  if (caught === undefined)
    throw new Error(`expected a database error matching ${pattern}, but the query succeeded`);
  const message = dbErrorMessage(caught);
  if (!pattern.test(message)) {
    throw new Error(`expected a database error matching ${pattern}, got: ${message}`, {
      cause: caught,
    });
  }
}
