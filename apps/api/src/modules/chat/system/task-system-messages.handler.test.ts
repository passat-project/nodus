import { TASK_EVENTS, type DomainEvent } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { TaskSystemMessagesHandler } from './task-system-messages.handler.js';

function makeEvent(
  type: string,
  payload: Record<string, unknown>,
  actorId: string | null = 'u-actor',
): DomainEvent<Record<string, unknown>> {
  return {
    id: 'evt-task-1',
    type,
    payload: { taskId: 'task-1', number: 10, audience: [], ...payload },
    actorId,
    aggregateType: 'task',
    aggregateId: 'task-1',
    createdAt: '2026-12-12T10:00:00.000Z',
  };
}

function setup() {
  const systemMessages = { post: vi.fn().mockResolvedValue(true) };
  const taskChat = { sync: vi.fn().mockResolvedValue('conv-task-1') };
  const userProfiles = {
    findRefs: vi.fn().mockResolvedValue([
      { id: 'u1', displayName: 'Иванов Иван Иванович', avatarUrl: null },
      { id: 'u2', displayName: 'Петрова Анна Сергеевна', avatarUrl: null },
    ]),
  };
  const registry = {
    definitions: vi.fn().mockResolvedValue([{ id: 'cf-1', name: 'Шифр раздела', type: 'text' }]),
  };
  const handler = new TaskSystemMessagesHandler(
    systemMessages as never,
    taskChat as never,
    userProfiles as never,
    undefined,
    registry as never,
  );
  return { handler, systemMessages, taskChat };
}

describe('TaskSystemMessagesHandler (#733)', () => {
  it('пишет смену статуса без причины, пропускает с причиной/итогом и workflow_migration', async () => {
    const { handler, systemMessages } = setup();

    await handler.handle(
      makeEvent(TASK_EVENTS.STAGE_CHANGED, {
        cause: 'workflow_migration',
        toStageName: 'В работе',
      }),
    );
    await handler.handle(
      makeEvent(TASK_EVENTS.STAGE_CHANGED, {
        recordId: 'rec-1',
        comment: 'Ждём согласования',
        toStageName: 'Приостановлена',
      }),
    );
    expect(systemMessages.post).not.toHaveBeenCalled();

    await handler.handle(
      makeEvent(TASK_EVENTS.STAGE_CHANGED, {
        transitionName: 'Взять в работу',
        fromStageName: 'Новая',
        toStageName: 'В работе',
      }),
    );
    expect(systemMessages.post).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'conv-task-1',
        block: expect.objectContaining({
          event: 'stage_changed',
          entity: 'task',
          transitionName: 'Взять в работу',
          fromStageName: 'Новая',
          toStageName: 'В работе',
        }),
      }),
    );
  });

  it('пишет смену ответственного и участников, игнорируя silent', async () => {
    const { handler, systemMessages } = setup();
    await handler.handle(
      makeEvent(TASK_EVENTS.ASSIGNED, { previousAssigneeId: 'u1', assigneeId: 'u2' }),
    );
    expect(systemMessages.post).toHaveBeenLastCalledWith(
      expect.objectContaining({
        block: expect.objectContaining({
          event: 'assignee_changed',
          fromName: 'Иван Иванов',
          toName: 'Анна Петрова',
        }),
      }),
    );

    systemMessages.post.mockClear();
    await handler.handle(
      makeEvent(TASK_EVENTS.PARTICIPANTS_CHANGED, {
        added: [{ userId: 'u2', role: 'observer' }],
        removed: [],
        silent: true,
      }),
    );
    expect(systemMessages.post).not.toHaveBeenCalled();

    await handler.handle(
      makeEvent(TASK_EVENTS.PARTICIPANTS_CHANGED, {
        added: [{ userId: 'u2', role: 'observer' }],
        removed: ['u1'],
        lockReason: 'По решению ГИПа',
      }),
    );
    expect(systemMessages.post).toHaveBeenCalledTimes(2);
  });

  it('склеивает поля и кастомные атрибуты в одну строку, пропускает formulaWrite', async () => {
    const { handler, systemMessages } = setup();
    await handler.handle(
      makeEvent(TASK_EVENTS.UPDATED, {
        fields: ['cf.cf-1'],
        formulaWrite: true,
        customFieldChanges: [{ fieldId: 'cf-1', from: 'АР', to: 'КР' }],
      }),
    );
    expect(systemMessages.post).not.toHaveBeenCalled();

    await handler.handle(
      makeEvent(TASK_EVENTS.UPDATED, {
        fields: ['title', 'priority', 'deadline', 'cf.cf-1'],
        title: 'Новое имя',
        previousTitle: 'Старое имя',
        priority: 'high',
        previousPriority: 'normal',
        deadlineChanged: true,
        deadline: '2026-12-20T15:00:00.000Z',
        previousDeadline: '2026-12-15T15:00:00.000Z',
        customFieldChanges: [{ fieldId: 'cf-1', from: 'АР', to: 'КР' }],
        lockReason: 'Уточнение',
      }),
    );
    expect(systemMessages.post).toHaveBeenCalledTimes(1);
    expect(systemMessages.post).toHaveBeenCalledWith(
      expect.objectContaining({
        block: expect.objectContaining({
          event: 'fields_changed',
          lockReason: 'Уточнение',
          items: expect.arrayContaining([
            expect.objectContaining({ label: 'Шифр раздела', from: 'АР', to: 'КР' }),
          ]),
        }),
      }),
    );
  });

  it('пишет скорый срок, просрочку (без аватара), ручной результат (без fromTransition) и смену типа', async () => {
    const { handler, systemMessages } = setup();
    await handler.handle(
      makeEvent(TASK_EVENTS.DEADLINE_SOON, { deadline: '2026-12-21T14:00:00.000Z' }, null),
    );
    expect(systemMessages.post).toHaveBeenLastCalledWith(
      expect.objectContaining({
        actorId: null,
        block: expect.objectContaining({ event: 'task_deadline_soon', systemActor: true }),
      }),
    );

    await handler.handle(
      makeEvent(TASK_EVENTS.OVERDUE, { deadline: '2026-12-12T15:00:00.000Z' }, null),
    );
    expect(systemMessages.post).toHaveBeenLastCalledWith(
      expect.objectContaining({
        actorId: null,
        block: expect.objectContaining({ event: 'task_overdue', systemActor: true }),
      }),
    );

    systemMessages.post.mockClear();
    await handler.handle(makeEvent(TASK_EVENTS.RESULT_SET, { fromTransition: true, excerpt: 'x' }));
    expect(systemMessages.post).not.toHaveBeenCalled();

    await handler.handle(
      makeEvent(TASK_EVENTS.RESULT_SET, {
        resultId: '11111111-1111-4111-8111-111111111111',
        excerpt: 'Чертежи согласованы',
        sourceMessageId: '22222222-2222-4222-8222-222222222222',
        files: [
          {
            fileId: '33333333-3333-4333-8333-333333333333',
            name: 'КЖ.pdf',
            mime: 'application/pdf',
            size: 4096,
          },
        ],
      }),
    );
    expect(systemMessages.post).toHaveBeenLastCalledWith(
      expect.objectContaining({
        block: expect.objectContaining({
          event: 'task_result_set',
          resultId: '11111111-1111-4111-8111-111111111111',
          excerpt: 'Чертежи согласованы',
          targetMessageId: '22222222-2222-4222-8222-222222222222',
          files: [
            expect.objectContaining({
              fileId: '33333333-3333-4333-8333-333333333333',
              name: 'КЖ.pdf',
            }),
          ],
        }),
      }),
    );

    await handler.handle(makeEvent(TASK_EVENTS.TYPE_CHANGED, { typeName: 'Согласование' }));
    expect(systemMessages.post).toHaveBeenLastCalledWith(
      expect.objectContaining({
        block: expect.objectContaining({
          event: 'fields_changed',
          items: [expect.objectContaining({ to: 'Согласование' })],
        }),
      }),
    );
  });
});
