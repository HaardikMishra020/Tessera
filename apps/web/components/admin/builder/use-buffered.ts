'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/** Returned by a commit that refuses the local value (it stays on screen, uncommitted). */
export const REFUSED: unique symbol = Symbol('refused');

/** How long typing may pause before the value is committed as one undo step. */
export const COMMIT_DELAY_MS = 600;

export interface Buffered<L> {
  value: L;
  /** Sets the local value; commits after a pause, or at once with `immediate`. */
  set: (next: L, options?: { immediate?: boolean }) => void;
  /** Commits a pending value now (on blur or Enter). */
  flush: () => void;
}

/**
 * Local editing state over a value that lives in the builder's undo history. Typing changes the
 * local value at once and commits it after a pause or on blur, so a word typed is one undo step,
 * not one per key. `commit` turns the local value into the new outside value, or returns
 * {@link REFUSED} when it is not valid yet (an incomplete filter): the local value then stays.
 * When the outside value changes for another reason (undo, the JSON view) the local value is
 * reset from it, unless the user has an edit pending.
 */
export function useBuffered<E, L>(
  external: E,
  toLocal: (value: E) => L,
  commit: (local: L) => E | typeof REFUSED,
  delay: number = COMMIT_DELAY_MS,
): Buffered<L> {
  const externalKey = JSON.stringify(external) ?? 'undefined';
  const [state, setState] = useState(() => ({ key: externalKey, value: toLocal(external) }));
  const pending = useRef<{ value: L } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const commitRef = useRef(commit);

  useEffect(() => {
    commitRef.current = commit;
  });

  if (state.key !== externalKey && pending.current === null) {
    setState({ key: externalKey, value: toLocal(external) });
  }

  const flush = useCallback(() => {
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    const next = pending.current;
    if (!next) return;
    pending.current = null;
    const result = commitRef.current(next.value);
    if (result === REFUSED) return;
    setState({ key: JSON.stringify(result) ?? 'undefined', value: next.value });
  }, []);

  const set = useCallback(
    (next: L, options: { immediate?: boolean } = {}) => {
      pending.current = { value: next };
      setState((s) => ({ ...s, value: next }));
      if (timer.current !== null) clearTimeout(timer.current);
      if (options.immediate) flush();
      else timer.current = setTimeout(flush, delay);
    },
    [delay, flush],
  );

  // Commit whatever is pending when the editor goes away (another widget selected).
  useEffect(() => flush, [flush]);

  return { value: state.value, set, flush };
}
