import { describe, expect, it, vi } from 'vitest';

import { AutomationContext } from '../automation/automation-context.js';
import type { TransactionClient } from '../database/transaction-runner.js';
import { ClientTabContext, ORIGIN_TAB_PAYLOAD_KEY } from '../http/client-tab-context.js';
import { EventBus } from './event-bus.js';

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
        aggregateType: 'task',
        aggregateId: 't1',
        payload: { id: 't1', title: 'Задача' },
      },
    });
  });

  it('системное событие — actorId null по умолчанию', async () => {
    const create = vi.fn().mockResolvedValue({});
    const tx = { event: { create } } as unknown as TransactionClient;
    await new EventBus().emit(tx, 'workflow.escalated', { id: 'w1' });
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({ actorId: null }),
    });
  });

  it('добавляет _originTabId из ClientTabContext для прямых мутаций и не добавляет внутри автоматизации (#1967)', async () => {
    const create = vi.fn().mockResolvedValue({});
    const tx = { event: { create } } as unknown as TransactionClient;
    const bus = new EventBus();

    await ClientTabContext.run('tab-alpha-1234', () =>
      bus.emit(tx, 'task.updated', { taskId: 't1' }, { actorId: 'u1' }),
    );
    expect(create).toHaveBeenLastCalledWith({
      data: expect.objectContaining({
        payload: { taskId: 't1', [ORIGIN_TAB_PAYLOAD_KEY]: 'tab-alpha-1234' },
      }),
    });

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
    const lastPayload = create.mock.calls.at(-1)?.[0]?.data?.payload as Record<string, unknown>;
    expect(lastPayload[ORIGIN_TAB_PAYLOAD_KEY]).toBeUndefined();
    expect(lastPayload.via).toBeDefined();
  });
});
