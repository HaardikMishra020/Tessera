import { describe, expect, it } from 'vitest';
import {
  EventBus,
  InMemoryAuditWriter,
  InMemoryOutboxStore,
  createTenantContext,
} from '../src/index';

const ctx = createTenantContext({
  tenantId: '11111111-1111-4111-8111-111111111111',
  actorType: 'system',
});

describe('EventBus with the in-memory outbox', () => {
  it('delivers each published event to every handler exactly once', async () => {
    const store = new InMemoryOutboxStore();
    const bus = new EventBus(store);
    const seen: string[] = [];
    bus.on('records.written', async (e) => void seen.push(`a:${e.id}`));
    bus.on('records.written', async (e) => void seen.push(`b:${e.id}`));
    const e1 = await bus.publish(ctx, 'records.written', { count: 1 });
    const e2 = await bus.publish(ctx, 'records.written', { count: 2 });
    expect(await bus.drain()).toEqual({ published: 2, failed: 0 });
    expect(await bus.drain()).toEqual({ published: 0, failed: 0 });
    expect(seen.sort()).toEqual([`a:${e1.id}`, `a:${e2.id}`, `b:${e1.id}`, `b:${e2.id}`].sort());
  });

  it('keeps a failed event for the next drain with its error recorded', async () => {
    const store = new InMemoryOutboxStore();
    const bus = new EventBus(store);
    let calls = 0;
    bus.on('runs.completed', async () => {
      calls += 1;
      if (calls === 1) throw new Error('downstream unavailable');
    });
    await bus.publish(ctx, 'runs.completed', {});
    expect(await bus.drain()).toEqual({ published: 0, failed: 1 });
    expect(store.rows[0]?.attempts).toBe(1);
    expect(store.rows[0]?.lastError).toBe('downstream unavailable');
    expect(await bus.drain()).toEqual({ published: 1, failed: 0 });
  });

  it('rejects event types that are not area.verb', async () => {
    const bus = new EventBus(new InMemoryOutboxStore());
    await expect(bus.publish(ctx, 'RecordsWritten', {})).rejects.toThrow(/area\.verb/);
  });
});

describe('InMemoryAuditWriter', () => {
  it('stamps the actor, tenant and correlation id from the context', async () => {
    const writer = new InMemoryAuditWriter();
    await writer.write(ctx, { action: 'config.publish', targetType: 'page', targetId: 'overview' });
    expect(writer.records[0]).toMatchObject({
      tenantId: ctx.tenantId,
      actorType: 'system',
      actorId: null,
      correlationId: ctx.correlationId,
      targetId: 'overview',
    });
  });
});
