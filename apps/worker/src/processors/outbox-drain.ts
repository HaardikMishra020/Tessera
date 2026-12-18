import { EventBus, type DomainEvent } from '@tessera/core';
import { PgOutboxDrainer, type Database } from '@tessera/db';

/**
 * `outbox.drain`: deliver pending domain events to in-process subscribers (ADR 0001). Runs as a
 * BullMQ repeatable job every few seconds. Subscribers are registered here by core and modules.
 */
export function createEventBus(
  db: Database,
  log: (line: string) => void = () => undefined,
): EventBus {
  const bus = new EventBus({
    append: async () => {
      throw new Error(
        'the worker never publishes through the bus; producers append inside their own transactions',
      );
    },
    drain: (limit, handle) => new PgOutboxDrainer(db).drain(limit, handle),
  });
  // Observability subscriber: every event is logged once with its correlation id.
  for (const type of ['entity_types.changed', 'records.written', 'uploads.received']) {
    bus.on(type, async (event: DomainEvent) =>
      log(`${event.type} tenant=${event.tenantId} correlation=${event.correlationId}`),
    );
  }
  return bus;
}

export async function drainOutbox(
  bus: EventBus,
  limit = 200,
): Promise<{ published: number; failed: number }> {
  let total = { published: 0, failed: 0 };
  for (;;) {
    const r = await bus.drain(limit);
    total = { published: total.published + r.published, failed: total.failed + r.failed };
    if (r.published < limit) return total;
  }
}
