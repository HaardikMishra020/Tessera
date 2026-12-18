import { randomUUID } from 'node:crypto';
import type { TenantContext } from './tenant-context';

/**
 * Domain events (ADR 0001): emitted by the module that owns a change, persisted to the outbox in
 * the same transaction, and dispatched to subscribers by the worker's drain job. Modules subscribe
 * instead of calling each other. Event types are dotted: records.written, runs.completed,
 * config.published.
 */
export interface DomainEvent<TPayload = unknown> {
  id: string;
  type: string;
  tenantId: string;
  payload: TPayload;
  correlationId: string;
  occurredAt: string;
}

const EVENT_TYPE = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;

export function createEvent<T>(ctx: TenantContext, type: string, payload: T): DomainEvent<T> {
  if (!EVENT_TYPE.test(type)) throw new Error(`Event type "${type}" must look like area.verb`);
  return {
    id: randomUUID(),
    type,
    tenantId: ctx.tenantId,
    payload,
    correlationId: ctx.correlationId,
    occurredAt: new Date().toISOString(),
  };
}

/** Where pending events wait between the producer's transaction and the drain. */
export interface OutboxStore {
  /** Append inside the producer's transaction. */
  append(event: DomainEvent): Promise<void>;
  /**
   * Claim up to `limit` unpublished events for exclusive processing, run `handle` on each, and
   * record the outcome: published on success, attempts + last_error on failure. Claimed rows are
   * invisible to concurrent drains, which is what makes delivery exactly once per drain cycle.
   * Returns the number of events handled successfully.
   */
  drain(limit: number, handle: (event: DomainEvent) => Promise<void>): Promise<DrainResult>;
}

export interface DrainResult {
  published: number;
  failed: number;
}

export type EventHandler<T = unknown> = (event: DomainEvent<T>) => Promise<void>;

/**
 * In-process subscription table. Handlers are registered at startup by core and modules; the
 * worker's drain dispatches each stored event to every handler for its type. A handler that throws
 * fails the whole event, which is retried on the next drain.
 */
export class EventBus {
  private readonly handlers = new Map<string, EventHandler[]>();

  constructor(private readonly outbox: OutboxStore) {}

  on<T>(type: string, handler: EventHandler<T>): void {
    if (!EVENT_TYPE.test(type)) throw new Error(`Event type "${type}" must look like area.verb`);
    const list = this.handlers.get(type) ?? [];
    list.push(handler as EventHandler);
    this.handlers.set(type, list);
  }

  handlersFor(type: string): readonly EventHandler[] {
    return this.handlers.get(type) ?? [];
  }

  /** Persist an event. Must be called inside the transaction that made the change it describes. */
  async publish<T>(ctx: TenantContext, type: string, payload: T): Promise<DomainEvent<T>> {
    const event = createEvent(ctx, type, payload);
    await this.outbox.append(event);
    return event;
  }

  /** One drain cycle. The worker calls this on a schedule and after each publish signal. */
  async drain(limit = 100): Promise<DrainResult> {
    return this.outbox.drain(limit, async (event) => {
      for (const handler of this.handlersFor(event.type)) await handler(event);
    });
  }
}

/** For unit tests: an outbox that lives in memory but honours the claim semantics. */
export class InMemoryOutboxStore implements OutboxStore {
  readonly rows: {
    event: DomainEvent;
    publishedAt: string | null;
    attempts: number;
    lastError: string | null;
    claimed: boolean;
  }[] = [];

  async append(event: DomainEvent): Promise<void> {
    this.rows.push({ event, publishedAt: null, attempts: 0, lastError: null, claimed: false });
  }

  async drain(limit: number, handle: (event: DomainEvent) => Promise<void>): Promise<DrainResult> {
    const batch = this.rows.filter((r) => r.publishedAt === null && !r.claimed).slice(0, limit);
    for (const r of batch) r.claimed = true;
    const result: DrainResult = { published: 0, failed: 0 };
    for (const r of batch) {
      try {
        await handle(r.event);
        r.publishedAt = new Date().toISOString();
        result.published += 1;
      } catch (e) {
        r.attempts += 1;
        r.lastError = e instanceof Error ? e.message : String(e);
        result.failed += 1;
      } finally {
        r.claimed = false;
      }
    }
    return result;
  }
}
