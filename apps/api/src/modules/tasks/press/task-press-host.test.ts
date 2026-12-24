import { describe, expect, it, vi } from 'vitest';

import { TaskPressHost } from './task-press-host.js';

/** Хост сбора категории `task` (#463): задачные детали цикла — роли и
 *  атрибуты источников, видимость (конфиденциальная задача/секретный проект),
 *  личные эффекты сдачи (время и сообщения итога), блокировки и чтения
 *  публикации. */

const TASK = {
  id: 't1',
  number: 7,
  title: 'Сдать отчёт',
  typeId: 'type1',
  stageId: 's1',
  workflowId: 'wf1',
  projectId: null,
  creatorId: 'creator',
  assigneeId: 'assignee',
  systemState: 'active',
  confidential: false,
  customFields: {},
  participants: [
    { userId: 'co1', role: 'coexecutor' },
    { userId: 'co2', role: 'coexecutor' },
    { userId: 'obs', role: 'observer' },
  ],
};

const FIELD1 = 'a0000000-0000-4000-8000-000000000001';
const FIELD2 = 'a0000000-0000-4000-8000-000000000002';

const RECORD = {
  id: 't1',
  stageId: 's1',
  workflowId: 'wf1',
  typeId: 'type1',
  projectId: null,
  creatorId: 'creator',
  systemState: 'active',
};

function host(taskOverrides: Record<string, unknown> = {}) {
  const task = { ...TASK, ...taskOverrides };
  const tasks = {
    findWithParticipants: vi.fn(async () => task),
    findPressRecord: vi.fn(async () => task),
    lock: vi.fn(async () => void 0),
    liveIdsInStages: vi.fn(async () => ['t1']),
  };
  const hostRepo = {
    openTransitionIdsForWorkflow: vi.fn(async () => ['tr1']),
    openRecordsForWorkflow: vi.fn(async () => []),
  };
  const projects = {
    lockProject: vi.fn(async () => void 0),
    visibilityOf: vi.fn(async (): Promise<'open' | 'secret' | null> => 'open'),
  };
  const time = { addManualInTx: vi.fn(async () => ({ id: 'time1' })), removeInTx: vi.fn() };
  const messages = {
    taskMessages: vi.fn(async (_taskId: string, ids: string[]) =>
      ids.map((id) => ({ messageId: id, attachmentCount: 0, attachmentIds: [] as string[] })),
    ),
  };
  const customFields = {
    definitions: vi.fn(async () => [
      { id: FIELD1, name: 'Сотрудники', type: 'user', settings: { multiple: true } },
      { id: FIELD2, name: 'Текст', type: 'text' },
    ]),
  };
  const users = { filterActiveUserIds: vi.fn(async (ids: string[]) => ids) };
  const projectChat = {
    roster: vi.fn(async () => ({ managerId: 'manager', memberIds: ['co1', 'co2'] })),
  };
  const service = new TaskPressHost(
    tasks as never,
    hostRepo as never,
    projects as never,
    time as never,
    messages as never,
    customFields as never,
    users as never,
    projectChat as never,
    { updated: vi.fn(), submitted: vi.fn(), returned: vi.fn() } as never,
  );
  return { service, tasks, hostRepo, projects, time, messages, customFields, users, projectChat };
}

describe('TaskPressHost (#463)', () => {
  it('блокировка: проект → задача (канонический порядок, #541)', async () => {
    const { service, tasks, projects } = host({ projectId: 'p1' });
    const record = await service.lockForPress({} as never, 't1');
    expect(projects.lockProject).toHaveBeenCalledWith(expect.anything(), 'p1');
    expect(tasks.lock).toHaveBeenCalledWith(expect.anything(), 't1');
    expect(record).toEqual({ ...RECORD, projectId: 'p1' });
  });

  it('источники: соисполнители, ответственный+соисполнители и роли', async () => {
    const { service } = host();
    await expect(
      service.sourcePeople({} as never, RECORD, { kind: 'coexecutors' }),
    ).resolves.toEqual(['co1', 'co2']);
    await expect(
      service.sourcePeople({} as never, RECORD, { kind: 'assignee_and_coexecutors' }),
    ).resolves.toEqual(['assignee', 'co1', 'co2']);
    await expect(
      service.sourcePeople({} as never, RECORD, {
        kind: 'role',
        roles: ['assignee', 'coexecutor'],
      }),
    ).resolves.toEqual(['assignee', 'co1', 'co2']);
  });

  it('источник «поле»: атрибуты «Сотрудник»/«Сотрудники», не-сотрудник пуст', async () => {
    const { service } = host({ customFields: { [FIELD1]: ['u2', 'u1'], [FIELD2]: 'u1' } });
    await expect(
      service.sourcePeople({} as never, RECORD, { kind: 'field', field: `cf.${FIELD1}` }),
    ).resolves.toEqual(['u2', 'u1']);
    await expect(
      service.sourcePeople({} as never, RECORD, { kind: 'field', field: `cf.${FIELD2}` }),
    ).resolves.toEqual([]);
  });

  it('общие источники «Сотрудники»/«Все сотрудники» — движок решает сам', async () => {
    const { service } = host();
    await expect(
      service.sourcePeople({} as never, RECORD, { kind: 'employees', userIds: ['u1'] }),
    ).resolves.toBeNull();
    await expect(
      service.sourcePeople({} as never, RECORD, { kind: 'all_employees' }),
    ).resolves.toBeNull();
  });

  it('видимость: конфиденциальная задача — только её роли (#434, security)', async () => {
    const { service } = host({ confidential: true });
    await expect(
      service.visibleOnly({} as never, RECORD, ['u1', 'co1', 'assignee']),
    ).resolves.toEqual(['co1', 'assignee']);
  });

  it('видимость: секретный проект — только участники проекта', async () => {
    const { service, projects, projectChat } = host({ projectId: 'secret-1' });
    projects.visibilityOf.mockResolvedValueOnce('secret');
    await expect(
      service.visibleOnly({} as never, { ...RECORD, projectId: 'secret-1' }, ['u1', 'co1', 'obs']),
    ).resolves.toEqual(['co1']);
    expect(projectChat.roster).toHaveBeenCalledWith('secret-1', expect.anything());
  });

  it('сдача: время участника и вложения сообщений итога', async () => {
    const { service, time, messages } = host();
    messages.taskMessages.mockResolvedValueOnce([
      { messageId: 'm1', attachmentCount: 2, attachmentIds: ['a1', 'a2'] },
      { messageId: 'm2', attachmentCount: 1, attachmentIds: ['b1'] },
    ]);
    const form = {
      enabled: true,
      sections: [{ kind: 'time', mode: 'if_empty' }, { kind: 'result' }],
    } as never;
    await expect(
      service.submitEffects(
        {} as never,
        RECORD,
        { id: 'u1' } as never,
        {
          time: { minutes: 30, date: '2026-11-09' },
          result: { text: 'Итог', messageIds: ['m1', 'm2'] },
        },
        form,
      ),
    ).resolves.toEqual({ timeEntryId: 'time1', fileCount: 3 });
    expect(time.addManualInTx).toHaveBeenCalledTimes(1);
  });

  it('сдача: чужое/удалённое сообщение — 404 без отметки', async () => {
    const { service, messages } = host();
    messages.taskMessages.mockResolvedValueOnce([]);
    await expect(
      service.submitEffects(
        {} as never,
        RECORD,
        { id: 'u1' } as never,
        { result: { text: 'Итог', messageIds: ['alien'] } },
        { enabled: false, sections: [] } as never,
      ),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('отзыв снимает запись времени отметки', async () => {
    const { service, time } = host();
    await service.withdrawEffects({} as never, RECORD, { id: 'u1' } as never, {
      timeEntryId: 'time1',
    });
    expect(time.removeInTx).toHaveBeenCalledWith(expect.anything(), 'u1', 'time1');
  });

  it('публикация: живые задачи стадий и открытые кнопки — через хост', async () => {
    const { service, tasks, hostRepo } = host();
    await expect(service.liveIdsInStages('wf1', ['s1'])).resolves.toEqual(['t1']);
    await expect(service.openTransitionIdsForWorkflow('wf1')).resolves.toEqual(['tr1']);
    await expect(service.openRecordsForWorkflow('wf1')).resolves.toEqual([]);
    expect(tasks.liveIdsInStages).toHaveBeenCalledWith('wf1', ['s1']);
    expect(hostRepo.openTransitionIdsForWorkflow).toHaveBeenCalledWith('wf1', undefined);
  });
});
