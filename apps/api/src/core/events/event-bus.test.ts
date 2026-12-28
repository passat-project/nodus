import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { DomainEvent } from '@nodus/contracts';

import { AutomationContext } from '../automation/automation-context.js';
import type { PrismaService } from '../database/prisma.service.js';
import type { TransactionClient } from '../database/transaction-runner.js';
import { ClientTabContext } from '../http/client-tab-context.js';
import { EventBus } from './event-bus.js';
import { EventDispatcher } from './event-dispatcher.js';

describe('EventBus', () => {
  it('emit пишет событие в outbox через переданную транзакцию', async () => {
    const create = vi.fn().mockResolvedValue({});
    const tx = { event: { create } } as unknown as TransactionClient;
    const bus = new EventBus();

    await bus.emit(
      tx,
      'task.created',
      { id: 't1', title: 'Задача' },
      { actorId: 'u1', aggregateType: 'task', aggregateId: 't1' },
    );

    expect(create).toHaveBeenCalledWith({
      data: {
        type: 'task.created',
        actorId: 'u1',
        originTabId: null,
        aggregateType: 'task',
        aggregateId: 't1',
        payload: { id: 't1', title: 'Задача' },
      },
    });
  });

  it('системное событие — actorId и originTabId null по умолчанию', async () => {
    const create = vi.fn().mockResolvedValue({});
    const tx = { event: { create } } as unknown as TransactionClient;
    await new EventBus().emit(tx, 'workflow.escalated', { id: 'w1' });
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({ actorId: null, originTabId: null }),
    });
  });

  it('пишет originTabId в отдельную колонку events.origin_tab_id (не загрязняя payload для .strict()-схем) и обнуляет его в автоматизации (#1967)', async () => {
    const create = vi.fn().mockResolvedValue({});
    const tx = { event: { create } } as unknown as TransactionClient;
    const bus = new EventBus();
    const strictPayloadSchema = z.object({ taskId: z.string() }).strict();

    await ClientTabContext.run('tab-alpha-1234', () =>
      bus.emit(tx, 'task.updated', { taskId: 't1' }, { actorId: 'u1' }),
    );
    expect(create).toHaveBeenLastCalledWith({
      data: expect.objectContaining({
        originTabId: 'tab-alpha-1234',
        payload: { taskId: 't1' },
      }),
    });
    const savedPayload = create.mock.calls.at(-1)?.[0]?.data?.payload;
    expect(strictPayloadSchema.safeParse(savedPayload).success).toBe(true);

    await ClientTabContext.run('tab-alpha-1234', () =>
      AutomationContext.run(
        {
          kind: 'rule',
          ruleId: '00000000-0000-4000-8000-0000000000r1'.replace('r', '1'),
          ruleName: 'Правило',
          sourceKind: 'task',
          sourceId: '00000000-0000-4000-8000-000000000002',
          cascade: false,
          chain: 1,
        },
        () => bus.emit(tx, 'task.updated', { taskId: 't1' }, { actorId: 'u1' }),
      ),
    );
    const lastData = create.mock.calls.at(-1)?.[0]?.data as {
      originTabId: string | null;
      payload: Record<string, unknown>;
    };
    expect(lastData.originTabId).toBeNull();
    expect(lastData.payload.via).toBeDefined();
  });

  it('EventDispatcher доставляет событие из ClientTabContext в обработчик со .strict()-схемой без ошибок (#1967)', async () => {
    const strictSchema = z.object({ id: z.string(), title: z.string() }).strict();
    const stored: Array<{
      id: string;
      type: string;
      actorId: string | null;
      originTabId: string | null;
      payload: unknown;
      createdAt: Date;
    }> = [];
    const tx = {
      event: {
        create: vi.fn(async ({ data }: { data: (typeof stored)[number] }) => {
          stored.push({ ...data, id: 'e-strict', createdAt: new Date() });
          return stored[stored.length - 1];
        }),
      },
    } as unknown as TransactionClient;

    await ClientTabContext.run('tab-strict-1234', () =>
      new EventBus().emit(
        tx,
        'task.created',
        { id: 't-strict', title: 'Чистый payload' },
        { actorId: 'u1' },
      ),
    );
    expect(stored[0]?.originTabId).toBe('tab-strict-1234');

    const handle = vi.fn(async (ev: DomainEvent) => {
      strictSchema.parse(ev.payload);
    });
    class StrictHandler {
      static readonly eventType = 'task.created';
      handle = handle;
    }
    const prisma = {
      event: {
        findMany: vi.fn(async () => stored),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      eventDelivery: {
        findMany: vi.fn(async () => []),
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const dispatcher = new EventDispatcher(
      prisma as unknown as PrismaService,
      { getProviders: () => [{ instance: new StrictHandler() }] } as never,
      { setContext: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() } as never,
    );
    dispatcher.onModuleInit();
    void dispatcher.onModuleDestroy();
    await dispatcher.dispatchPending();

    expect(handle).toHaveBeenCalledTimes(1);
    expect(prisma.event.updateMany).toHaveBeenCalledTimes(1);
  });
});
