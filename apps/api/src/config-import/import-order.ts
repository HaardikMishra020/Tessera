/** One document of a group the import orders: its key and the keys it needs written first. */
export interface OrderNode {
  key: string;
  /** Keys this document refers to; only keys of the same group count. */
  references: readonly string[];
}

export type OrderResult =
  | { ok: true; order: number[] }
  | {
      ok: false;
      /** The positions of the documents on a cycle, in the order the cycle runs. */
      cycle: number[];
    };

/**
 * Orders one group of documents so that each comes after the documents of the same group it refers
 * to (Spec 09, R9.21: formula metrics after the metrics they use, entity types after the types they
 * reference). Documents keep their given order otherwise. A cycle cannot be written in any order,
 * so it is reported with the positions on it.
 */
export function orderByReferences(nodes: readonly OrderNode[]): OrderResult {
  const position = new Map<string, number>();
  for (const [i, node] of nodes.entries()) if (!position.has(node.key)) position.set(node.key, i);
  const state = new Array<'new' | 'open' | 'done'>(nodes.length).fill('new');
  const order: number[] = [];
  const path: number[] = [];

  const visit = (i: number): number[] | null => {
    if (state[i] === 'done') return null;
    if (state[i] === 'open') return path.slice(path.indexOf(i));
    state[i] = 'open';
    path.push(i);
    for (const ref of nodes[i]?.references ?? []) {
      const target = position.get(ref);
      if (target === undefined || target === i) continue;
      const cycle = visit(target);
      if (cycle) return cycle;
    }
    path.pop();
    state[i] = 'done';
    order.push(i);
    return null;
  };

  for (let i = 0; i < nodes.length; i += 1) {
    const cycle = visit(i);
    if (cycle) return { ok: false, cycle };
  }
  return { ok: true, order };
}
