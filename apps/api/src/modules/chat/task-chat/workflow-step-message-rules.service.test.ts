import { CHAT_SYSTEM_AUTHOR_ID, WORKFLOW_EVENTS, type DomainEvent } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { WorkflowStepMessageService } from './workflow-step-message.service.js';

const TASK = '00000000-0000-4000-8000-000000000301';
const PROJECT = '00000000-0000-4000-8000-000000000302';
const OWNER = '00000000-0000-4000-8000-000000000303';
const TASK_MEMBER = '00000000-0000-4000-8000-000000000304';
const CONVERSATION = '00000000-0000-4000-8000-000000000305';
const RULE = '00000000-0000-4000-8000-000000000306';
const TEXT = 'Задача создана — проверьте требования';

/** Собирает доменное событие `workflow.step_message` от автоматического правила. */
function ruleEvent(overrides: Record<string, unknown> = {}): DomainEvent<Record<string, unknown>> {
  return {
    id: '00000000-0000-4000-8000-000000000309',
    type: WORKFLOW_EVENTS.STEP_MESSAGE,
    actorId: OWNER,
    payload: {
      to: 'record_chat' as const,
      recordKind: 'task' as const,
      recordId: TASK,
      authorId: OWNER,
      text: TEXT,
      via: {
        kind: 'rule' as const,
        ruleId: RULE,
        ruleName: 'Уведомить при создании',
        sourceKind: 'task' as const,
        sourceId: TASK,
        cascade: false,
        chain: 1,
      },
      ...overrides,
    },
    createdAt: new Date().toISOString(),
  };
}

/** Инициализирует `WorkflowStepMessageService` с заданным составом участников беседы. */
function setup(members: { userId: string }[]) {
  const writes = {
    allocateSeqs: vi.fn(async () => 4n),
    findExisting: vi.fn(async () => null as unknown),
    insertMessage: vi.fn(async () => ({
      id: 'msg-rule-1',
      conversationId: CONVERSATION,
      seq: 4n,
      text: TEXT,
    })),
    touchLastMessageAt: vi.fn(async () => void 0),
  };
  const eventBus = { emit: vi.fn(async () => void 0) };
  const logger = { setContext: vi.fn(), info: vi.fn(), warn: vi.fn() };
  const conversations = { listMembers: vi.fn(async () => members) };
  const taskChat = { sync: vi.fn(async () => CONVERSATION) };
  const letterChat = { sync: vi.fn(async () => CONVERSATION) };
  const projectChat = { sync: vi.fn(async () => CONVERSATION) };
  const tasks = {
    projectIdOf: vi.fn(async () => PROJECT),
    publicProjectIdOf: vi.fn(async () => PROJECT),
  };
  const letters = {
    projectIdOf: vi.fn(async () => PROJECT),
    publicProjectIdOf: vi.fn(async () => PROJECT),
  };
  const service = new WorkflowStepMessageService(
    { run: (fn: (tx: unknown) => unknown) => fn({}) } as never,
    taskChat as never,
    letterChat as never,
    projectChat as never,
    writes as never,
    { toFreshDto: vi.fn(async () => ({ id: 'msg-rule-1' })) } as never,
    conversations as never,
    { revealHidden: vi.fn(async () => void 0) } as never,
    { applyMessageSent: vi.fn(async () => void 0) } as never,
    eventBus as never,
    { isEnabled: vi.fn(async () => true) } as never,
    tasks as never,
    { resultSnapshot: vi.fn(async () => null) } as never,
    letters as never,
    logger as never,
  );
  return { service, writes, eventBus, logger, taskChat, projectChat };
}

describe('шаг «Написать в чат» от правила автоматизации (#1966)', () => {
  it('владелец правила вне беседы задачи: пишет системно от CHAT_SYSTEM_AUTHOR_ID с source=rule', async () => {
    const { service, writes, eventBus } = setup([{ userId: TASK_MEMBER }]);
    await service.post(ruleEvent());

    expect(writes.insertMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: CONVERSATION,
        authorId: CHAT_SYSTEM_AUTHOR_ID,
        kind: 'step_message',
        payload: {
          kind: 'step_message',
          text: TEXT,
          buttonName: 'Уведомить при создании',
          source: 'rule',
          sourceKind: 'task',
          sourceId: TASK,
        },
      }),
      expect.anything(),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      'chat.message_sent',
      expect.objectContaining({
        conversationId: CONVERSATION,
        authorId: CHAT_SYSTEM_AUTHOR_ID,
      }),
      expect.objectContaining({ actorId: null }),
    );
  });

  it('владелец правила состоит в беседе задачи: сохраняет автора-владельца и source=rule', async () => {
    const { service, writes, eventBus } = setup([{ userId: OWNER }, { userId: TASK_MEMBER }]);
    await service.post(ruleEvent());

    expect(writes.insertMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        authorId: OWNER,
        payload: expect.objectContaining({
          buttonName: 'Уведомить при создании',
          source: 'rule',
        }),
      }),
      expect.anything(),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      'chat.message_sent',
      expect.objectContaining({ authorId: OWNER }),
      expect.objectContaining({ actorId: OWNER }),
    );
  });

  it('правило без владельца (CHAT_SYSTEM_AUTHOR_ID) передаёт actorId=null в sync и пишет системно', async () => {
    const { service, writes, taskChat, eventBus } = setup([{ userId: TASK_MEMBER }]);
    await service.post(ruleEvent({ authorId: CHAT_SYSTEM_AUTHOR_ID }));

    expect(taskChat.sync).toHaveBeenCalledWith(TASK, null);
    expect(writes.insertMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        authorId: CHAT_SYSTEM_AUTHOR_ID,
        payload: expect.objectContaining({ source: 'rule' }),
      }),
      expect.anything(),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      'chat.message_sent',
      expect.objectContaining({ authorId: CHAT_SYSTEM_AUTHOR_ID }),
      expect.objectContaining({ actorId: null }),
    );
  });

  it('правило с владельцем вне канала открытого проекта доставляет сообщение системно', async () => {
    const { service, writes, projectChat } = setup([{ userId: TASK_MEMBER }]);
    await service.post(ruleEvent({ to: 'project_channel' }));

    expect(projectChat.sync).toHaveBeenCalledWith(PROJECT, OWNER);
    expect(writes.insertMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        authorId: CHAT_SYSTEM_AUTHOR_ID,
        payload: expect.objectContaining({ source: 'rule' }),
      }),
      expect.anything(),
    );
  });

  it('пустая беседа без участников — warn без записи сообщения', async () => {
    const { service, writes, logger } = setup([]);
    await service.post(ruleEvent());

    expect(writes.allocateSeqs).not.toHaveBeenCalled();
    expect(writes.insertMessage).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
  });

  it('redelivery при смене членства (владелец вошёл/вышел из беседы) не дублирует сообщение (#1966)', async () => {
    // Кейс 1: раньше правило писало системно, к моменту redelivery владелец вошёл в беседу.
    const joined = setup([{ userId: OWNER }, { userId: TASK_MEMBER }]);
    joined.writes.findExisting.mockResolvedValueOnce({ id: 'existing-system-msg' });
    await joined.service.post(ruleEvent());

    expect(joined.writes.findExisting).toHaveBeenCalledWith(
      CHAT_SYSTEM_AUTHOR_ID,
      'workflow-step:00000000-0000-4000-8000-000000000309',
      expect.anything(),
    );
    expect(joined.writes.insertMessage).not.toHaveBeenCalled();
    expect(joined.eventBus.emit).not.toHaveBeenCalled();

    // Кейс 2: раньше правило писало от владельца, к моменту redelivery владелец вышел из беседы.
    const left = setup([{ userId: TASK_MEMBER }]);
    left.writes.findExisting.mockResolvedValueOnce({ id: 'existing-owner-msg' });
    await left.service.post(ruleEvent());

    expect(left.writes.findExisting).toHaveBeenCalledWith(
      OWNER,
      'workflow-step:00000000-0000-4000-8000-000000000309',
      expect.anything(),
    );
    expect(left.writes.insertMessage).not.toHaveBeenCalled();
    expect(left.eventBus.emit).not.toHaveBeenCalled();
  });
});
