import { describe, expect, it, vi } from 'vitest';
import { TASK_EVENTS, type DomainEvent } from '@nodus/contracts';

import { TaskAccessLostWriter, TaskUpdatedAccessLostHandler } from './task-access-lost.handler.js';

const event = (payload: Record<string, unknown>) => ({ payload }) as unknown as DomainEvent<never>;

function setup(roster: { creatorId: string; members: { userId: string }[] } | null) {
  const service = { purgeBySourceForUsers: vi.fn().mockResolvedValue(0) };
  const flags = { isEnabled: vi.fn().mockResolvedValue(true) };
  const tasks = { roster: vi.fn().mockResolvedValue(roster) };
  const writer = new TaskAccessLostWriter(service as never, flags as never, tasks as never);
  return { writer, service, tasks };
}

describe('TaskAccessLostWriter (#311)', () => {
  it('снятый участник и прежний ответственный вне состава — их уведомления удаляются', async () => {
    const { writer, service } = setup({ creatorId: 'c', members: [{ userId: 'a2' }] });
    await writer.handle(event({ taskId: 't1', removed: ['u1'], previousAssigneeId: 'a1' }));
    expect(service.purgeBySourceForUsers).toHaveBeenCalledWith('task', 't1', ['u1', 'a1']);
  });

  it('оставшийся в составе (смена роли, постановщик в отфильтрованном members) — не трогаем', async () => {
    const { writer, service } = setup({
      creatorId: 'a1',
      members: [{ userId: 'a1' }, { userId: 'u1' }],
    });
    await writer.handle(event({ taskId: 't1', removed: ['u1'], previousAssigneeId: 'a1' }));
    expect(service.purgeBySourceForUsers).toHaveBeenCalledWith('task', 't1', []);
  });

  it('без кандидатов — порт не читается', async () => {
    const { writer, tasks, service } = setup(null);
    await writer.handle(event({ taskId: 't1', removed: [], previousAssigneeId: null }));
    expect(tasks.roster).not.toHaveBeenCalled();
    expect(service.purgeBySourceForUsers).not.toHaveBeenCalled();
  });

  it('при переносе задачи в секретный проект очищает уведомления внешних пользователей, включая автора вне проекта', async () => {
    const service = { purgeBySourceForUsers: vi.fn().mockResolvedValue(1) };
    const flags = { isEnabled: vi.fn().mockResolvedValue(true) };
    // В `roster.members` постановщик `u-creator-out` уже отфильтрован `filterSecretProjectAudience`.
    const tasks = {
      roster: vi
        .fn()
        .mockResolvedValue({ creatorId: 'u-creator-out', members: [{ userId: 'u-in' }] }),
    };
    const accessRepo = {
      findUserIdsBySource: vi.fn().mockResolvedValue(['u-creator-out', 'u-in', 'u-ext', 'u-dir']),
    };
    const projects = { visibilityOf: vi.fn().mockResolvedValue('secret') };
    const roleMembership = {
      holdersOf: vi.fn().mockResolvedValue([{ id: 'u-dir', displayName: 'Директор' }]),
    };

    const writer = new TaskAccessLostWriter(
      service as never,
      flags as never,
      tasks as never,
      accessRepo as never,
      projects as never,
      roleMembership as never,
    );
    const handler = new TaskUpdatedAccessLostHandler(writer);

    await handler.handle({
      type: TASK_EVENTS.UPDATED,
      payload: { taskId: 't-sec', fields: ['projectId'], projectId: 'p-secret' },
    } as unknown as DomainEvent<never>);

    expect(service.purgeBySourceForUsers).toHaveBeenCalledWith('task', 't-sec', [
      'u-creator-out',
      'u-ext',
    ]);
  });
});
