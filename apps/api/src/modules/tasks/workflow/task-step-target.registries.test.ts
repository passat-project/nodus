import { describe, expect, it, vi } from 'vitest';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { TaskStepTarget } from './task-step-target.js';

const TX = { tx: true } as unknown as TransactionClient;
const ACTOR = { actorId: 'actor-1' };
const FIELD_ID = '33333333-3333-4333-8333-3333333333f1';

describe('TaskStepTarget: точечный trustedFieldIds (#636, SEC-3)', () => {
  it('пробрасывает только явно указанные trustedFieldIds как Set и не включает глобальный обход', async () => {
    const task = {
      id: 't1',
      number: 7,
      typeId: 'type-1',
      title: 'Задача',
      creatorId: 'alice',
      assigneeId: 'bob',
      projectId: null,
      nodeId: null,
      parentId: null,
      customFields: {},
      participants: [],
    };
    const tasks = {
      lock: vi.fn(async () => void 0),
      findWithParticipants: vi.fn(async () => task),
    };
    const writer = { apply: vi.fn(async () => ({ customFieldChanges: [] })) };
    const target = new TaskStepTarget(
      tasks as never,
      writer as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await target.writeFields(
      TX,
      't1',
      {
        customFields: { [FIELD_ID]: 'row-1' },
        trustedFieldIds: [FIELD_ID],
        allowStageReadOnly: true,
      },
      ACTOR,
    );

    expect(writer.apply).toHaveBeenCalledWith(
      TX,
      { id: 'actor-1', permissions: [] },
      task,
      { customFields: { [FIELD_ID]: 'row-1' } },
      [],
      { stepWrite: true, trustedFieldIds: new Set([FIELD_ID]) },
    );

    // Без allowStageReadOnly флаг stepWrite не выставляется (защита readOnlyFields чужих задач, SEC-2).
    writer.apply.mockClear();
    await target.writeFields(TX, 't1', { customFields: { [FIELD_ID]: 'row-2' } }, ACTOR);
    expect(writer.apply).toHaveBeenCalledWith(
      TX,
      { id: 'actor-1', permissions: [] },
      task,
      { customFields: { [FIELD_ID]: 'row-2' } },
      [],
      {},
    );
  });
});
