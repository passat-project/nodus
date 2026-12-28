import { describe, expect, it, vi } from 'vitest';
import { CHAT_EVENTS, TASK_EVENTS } from '@nodus/contracts';

import type { TaskChatReader, TaskChatRoster } from '../../tasks/ports/task-chat-reader.port.js';
import {
  TaskStageChangedChatHandler,
  TaskTypeChangedChatHandler,
  TaskUpdatedChatHandler,
} from './task-chat.handlers.js';
import type { TaskChatRepository } from './task-chat.repository.js';
import { TaskChatService } from './task-chat.service.js';

const TX = { tx: true };
const TASK = 'task-1';
const CONV = 'conv-1';

function setup(opts: {
  roster: TaskChatRoster | null;
  /** Состав, прочитанный ПОСЛЕ блокировки (гонка), если отличается. */
  rosterAfterLock?: TaskChatRoster | null;
  existing?: boolean;
  current?: string[];
  canView?: boolean;
}) {
  const repo = {
    find: vi.fn().mockResolvedValue(opts.existing === false ? null : CONV),
    findOrCreate: vi.fn().mockResolvedValue({ id: CONV, created: true }),
    syncEntityState: vi.fn().mockResolvedValue({ changed: false, previousProjectId: null }),
    unmuteMember: vi.fn(),
    lock: vi.fn(),
    members: vi.fn().mockResolvedValue(opts.current ?? []),
    addMembers: vi.fn(async (_tx, _id, rows: { userId: string }[]) => rows.map((r) => r.userId)),
    removeMembers: vi.fn(),
  };
  const eventBus = { emit: vi.fn() };
  const order: string[] = [];
  const roster = vi.fn(async () => {
    order.push('roster');
    return opts.roster;
  });
  if (opts.rosterAfterLock !== undefined) {
    const afterLock = opts.rosterAfterLock;
    repo.lock.mockImplementation(async () => {
      roster.mockResolvedValue(afterLock);
    });
  }
  const reader: TaskChatReader = {
    roster,
    refs: vi.fn(),
    searchIds: vi.fn().mockResolvedValue([]),
    canView: vi.fn().mockResolvedValue(opts.canView ?? true),
    confidentialTaskIds: vi.fn().mockResolvedValue(new Set<string>()),
    isDecider: vi.fn().mockResolvedValue(false),
    deciderTaskIds: vi.fn().mockResolvedValue([]),
    canInviteObservers: vi.fn().mockResolvedValue(false),
  };
  const txRunner = {
    run: (fn: (tx: unknown) => unknown) => {
      order.push('tx');
      return fn(TX);
    },
  };
  const service = new TaskChatService(
    repo as unknown as TaskChatRepository,
    txRunner as never,
    eventBus as never,
    reader,
  );
  return { service, repo, eventBus, order };
}

const roster: TaskChatRoster = {
  creatorId: 'alice',
  members: [
    { userId: 'alice', muted: false },
    { userId: 'bob', muted: false },
    { userId: 'carol', muted: true },
  ],
};

describe('TaskChatService.sync (#252)', () => {
  it('новая беседа: постановщик — owner, наблюдатель без звука, conversation_created', async () => {
    const { service, repo, eventBus } = setup({ roster, existing: false });
    await expect(service.sync(TASK, 'alice')).resolves.toBe(CONV);
    expect(repo.findOrCreate).toHaveBeenCalledWith(TX, TASK, 'alice', null, false);
    expect(repo.addMembers).toHaveBeenCalledWith(TX, CONV, [
      { userId: 'alice', role: 'owner', muted: false },
      { userId: 'bob', role: 'member', muted: false },
      { userId: 'carol', role: 'member', muted: true },
    ]);
    expect(eventBus.emit).toHaveBeenCalledTimes(1);
    expect(eventBus.emit).toHaveBeenCalledWith(
      TX,
      CHAT_EVENTS.CONVERSATION_CREATED,
      expect.objectContaining({
        conversationId: CONV,
        type: 'task',
        memberIds: ['alice', 'bob', 'carol'],
      }),
      expect.anything(),
    );
  });

  it('существующая: добавляет новых, убирает выбывших, состав совпал — без событий', async () => {
    const { service, repo, eventBus } = setup({ roster, current: ['alice', 'bob', 'dave'] });
    await service.sync(TASK, 'alice');
    expect(repo.findOrCreate).not.toHaveBeenCalled();
    expect(repo.addMembers).toHaveBeenCalledWith(TX, CONV, [
      { userId: 'carol', role: 'member', muted: true },
    ]);
    expect(repo.removeMembers).toHaveBeenCalledWith(TX, CONV, ['dave']);
    expect(eventBus.emit).toHaveBeenCalledWith(
      TX,
      CHAT_EVENTS.MEMBER_ADDED,
      { conversationId: CONV, userIds: ['carol'], role: 'member' },
      expect.anything(),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      TX,
      CHAT_EVENTS.MEMBER_REMOVED,
      { conversationId: CONV, userId: 'dave', actorId: 'alice' },
      expect.anything(),
    );

    const same = setup({ roster, current: ['alice', 'bob', 'carol'] });
    await same.service.sync(TASK, 'alice');
    expect(same.eventBus.emit).not.toHaveBeenCalled();
  });

  it('гонка: состав применяется тот, что прочитан после блокировки', async () => {
    const withoutCarol = { ...roster, members: roster.members.slice(0, 2) };
    const { service, repo } = setup({
      roster,
      rosterAfterLock: withoutCarol,
      current: ['alice', 'bob', 'carol'],
    });
    await service.sync(TASK, 'alice');
    expect(repo.removeMembers).toHaveBeenCalledWith(TX, CONV, ['carol']);
  });

  it('задача удалена — состав беседы распускается, новая не создаётся', async () => {
    const { service, repo, eventBus } = setup({ roster: null, current: ['alice', 'bob'] });
    await expect(service.sync(TASK, 'alice')).resolves.toBeNull();
    expect(repo.findOrCreate).not.toHaveBeenCalled();
    expect(repo.removeMembers).toHaveBeenCalledWith(TX, CONV, ['alice', 'bob']);
    expect(eventBus.emit).toHaveBeenCalledTimes(2);

    const none = setup({ roster: null, existing: false });
    await expect(none.service.sync(TASK, null)).resolves.toBeNull();
    expect(none.repo.findOrCreate).not.toHaveBeenCalled();
  });

  it('состав читается ДО открытия транзакции (AUD-022), под локом — только гейт #252', async () => {
    const { service, order } = setup({ roster, current: ['alice', 'bob', 'carol'] });
    await service.sync(TASK, 'alice');
    const txIndex = order.indexOf('tx');
    // Первое чтение — вне транзакции: порт без tx не занимает второе соединение.
    expect(order.slice(0, txIndex)).toEqual(['roster']);
    // Повторное чтение под блокировкой осталось (порт не принимает tx) —
    // известное исключение AUD-022.
    expect(order.slice(txIndex)).toEqual(['tx', 'roster']);
  });
});

describe('TaskChatService.openForUser (#252)', () => {
  it('невидимая задача — 404 без записи', async () => {
    const { service, repo } = setup({ roster, canView: false });
    await expect(service.openForUser(TASK, { id: 'eve', permissions: [] })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(repo.find).not.toHaveBeenCalled();
  });

  it('видит задачу, но не участник (руководитель/view_all/отдел) — открывает беседу в тихом режиме (#1961)', async () => {
    const { service } = setup({ roster, current: ['alice', 'bob', 'carol'] });
    await expect(service.openForUser(TASK, { id: 'boss', permissions: [] })).resolves.toBe(CONV);
  });

  it('участник — беседа задачи', async () => {
    const { service } = setup({ roster, current: ['alice', 'bob', 'carol'] });
    await expect(service.openForUser(TASK, { id: 'carol', permissions: [] })).resolves.toBe(CONV);
  });
});

describe('TaskChatService и TaskUpdatedChatHandler реактивность (#1585)', () => {
  it('touchIfUnchanged и touchOnNoop эмитят chat.conversation_updated при unchanged составе/entity_closed', async () => {
    const { service, eventBus } = setup({ roster, current: ['alice', 'bob', 'carol'] });
    await service.sync(TASK, 'alice', { touchIfUnchanged: true });
    await service.syncEntityState(TASK, 'alice', true);
    expect(eventBus.emit).toHaveBeenCalledTimes(2);
    expect(eventBus.emit).toHaveBeenNthCalledWith(
      1,
      TX,
      CHAT_EVENTS.CONVERSATION_UPDATED,
      { conversationId: CONV, taskChanged: true },
      expect.anything(),
    );
    expect(eventBus.emit).toHaveBeenNthCalledWith(
      2,
      TX,
      CHAT_EVENTS.CONVERSATION_UPDATED,
      { conversationId: CONV, taskChanged: true },
      expect.anything(),
    );
  });

  it('TaskUpdatedChatHandler реагирует на deadline/assigneeId/stageId, а TaskStageChangedChatHandler и TaskTypeChangedChatHandler передают touchOnNoop=true и touch (#1585)', async () => {
    const chat = { syncEntityState: vi.fn(), touch: vi.fn(), sync: vi.fn() };
    const flags = { isEnabled: vi.fn(async () => true) };
    const updatedHandler = new TaskUpdatedChatHandler(chat as never, flags as never);
    const stageHandler = new TaskStageChangedChatHandler({
      runState: (event: never, touchOnNoop?: boolean) =>
        chat.syncEntityState(
          (event as { payload: { taskId: string } }).payload.taskId,
          'u1',
          touchOnNoop,
        ),
    } as never);
    const typeHandler = new TaskTypeChangedChatHandler({
      runTouch: (event: never) =>
        chat.touch((event as { payload: { taskId: string } }).payload.taskId, 'u1'),
    } as never);

    await updatedHandler.handle({
      id: 'e1',
      type: TASK_EVENTS.UPDATED,
      actorId: 'u1',
      createdAt: new Date().toISOString(),
      payload: { taskId: TASK, fields: ['deadline', 'assigneeId'] },
    } as never);
    expect(chat.touch).toHaveBeenCalledWith(TASK, 'u1');

    await typeHandler.handle({
      id: 'e2t',
      type: TASK_EVENTS.TYPE_CHANGED,
      actorId: 'u1',
      createdAt: new Date().toISOString(),
      payload: { taskId: TASK },
    } as never);
    expect(chat.touch).toHaveBeenCalledTimes(2);

    await stageHandler.handle({
      id: 'e2',
      type: TASK_EVENTS.STAGE_CHANGED,
      actorId: 'u1',
      createdAt: new Date().toISOString(),
      payload: { taskId: TASK },
    } as never);
    expect(chat.syncEntityState).toHaveBeenCalledWith(TASK, 'u1', true);
  });
});
