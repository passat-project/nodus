import { describe, expect, it, vi } from 'vitest';

import { TaskPressEvents } from './task-press-events.js';

/** События сбора категории `task` (#434, #463): прогресс карточки, блоки
 *  чата, адресные возвраты и уведомления ответственного. */

const TASK = {
  id: 't1',
  number: 7,
  title: 'Сдать отчёт',
  creatorId: 'c',
  assigneeId: 'a',
  participants: [{ userId: 'u1', role: 'coexecutor' }],
};

const RECORD = {
  id: 't1',
  stageId: 's1',
  workflowId: 'wf1',
  typeId: 'type1',
  projectId: null,
  creatorId: 'c',
  systemState: 'active',
};

const round = { entries: [{ userId: 'u1' }, { userId: 'u2' }], transitionName: 'Завершить' };

function events() {
  const emit = vi.fn(async () => void 0);
  const service = new TaskPressEvents(
    { findWithParticipants: vi.fn(async () => TASK) } as never,
    { emit } as never,
  );
  return { service, emit };
}

describe('TaskPressEvents (#434)', () => {
  it('прогресс адресного раунда идёт и участникам вне ролей', async () => {
    const { service, emit } = events();
    await service.updated({} as never, RECORD, 'a', round, {
      sources: [{ kind: 'coexecutors' }],
    });
    expect(emit).toHaveBeenCalledWith(
      expect.anything(),
      'task.updated',
      expect.objectContaining({
        audience: expect.arrayContaining(['c', 'a', 'u1', 'u2']),
        fields: ['press'],
      }),
      expect.anything(),
    );
  });

  it('broadcast-прогресс не раздувает аудиторию участниками', async () => {
    const { service, emit } = events();
    await service.updated({} as never, RECORD, 'a', round, {
      sources: [{ kind: 'all_employees' }],
    });
    const payload = (emit.mock.calls[0] as unknown[])[2] as { audience: string[] };
    expect(payload.audience).not.toContain('u2');
  });

  it('сдача и возврат пишут события блоков чата', async () => {
    const { service, emit } = events();
    await service.submitted(
      {} as never,
      RECORD,
      'u1',
      'Завершить',
      { text: 'Итог', messageIds: [], attachmentIds: [], fileCount: 2, minutes: 30, date: null },
      1,
      2,
    );
    await service.returned({} as never, RECORD, 'a', round, ['u2'], 'Доработать', false);
    expect(emit).toHaveBeenCalledWith(
      expect.anything(),
      'task.press_submitted',
      expect.objectContaining({
        broadcast: false,
        result: expect.objectContaining({ fileCount: 2 }),
      }),
      expect.anything(),
    );
    expect(emit).toHaveBeenCalledWith(
      expect.anything(),
      'task.press_returned',
      expect.objectContaining({ userIds: ['u2'], reason: 'Доработать', broadcast: false }),
      expect.anything(),
    );
  });

  it('broadcast-возврат адресует только возвращённым (и ролям задачи)', async () => {
    const { service, emit } = events();
    const wide = {
      entries: [{ userId: 'u1' }, { userId: 'u2' }, { userId: 'u3' }],
      transitionName: 'Завершить',
    };
    await service.returned({} as never, RECORD, 'a', wide, ['u3'], 'Причина', true);
    const payload = (emit.mock.calls[0] as unknown[])[2] as { audience: string[] };
    expect(payload.audience).toContain('u3');
    expect(payload.audience).not.toContain('u2');
  });

  it('старт адресного раунда: уведомление участникам и ролям задачи', async () => {
    const { service, emit } = events();
    await service.started({} as never, RECORD, {
      transitionName: 'Завершить',
      participantIds: ['u1'],
      broadcast: false,
      actorId: null,
    });
    expect(emit).toHaveBeenCalledWith(
      expect.anything(),
      'task.press_requested',
      expect.objectContaining({ participantIds: ['u1'], broadcast: false }),
      expect.anything(),
    );
  });

  it('кворум собран, но проверки не прошли — событие ответственному', async () => {
    const { service, emit } = events();
    await service.completionBlocked({} as never, RECORD, null, { transitionName: 'Завершить' }, [
      'Не внесено затраченное время',
    ]);
    expect(emit).toHaveBeenCalledWith(
      expect.anything(),
      'task.press_blocked',
      expect.objectContaining({
        audience: ['a'],
        reasons: ['Не внесено затраченное время'],
      }),
      expect.anything(),
    );
  });
});
