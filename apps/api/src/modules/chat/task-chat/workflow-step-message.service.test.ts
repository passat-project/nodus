import { WORKFLOW_EVENTS, type DomainEvent } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { WorkflowStepMessageService } from './workflow-step-message.service.js';

const TASK = '00000000-0000-4000-8000-000000000201';
const PROJECT = '00000000-0000-4000-8000-000000000202';
const AUTHOR = '00000000-0000-4000-8000-000000000203';
const OTHER_MEMBER = '00000000-0000-4000-8000-000000000208';
const CONVERSATION = '00000000-0000-4000-8000-000000000204';
const BUTTON = '00000000-0000-4000-8000-000000000205';
const EVENT_TASK = '00000000-0000-4000-8000-000000000206';

const payload = {
  to: 'record_chat' as const,
  recordKind: 'task' as const,
  recordId: TASK,
  authorId: AUTHOR,
  text: 'Комплект собран — проверьте состав',
  via: {
    kind: 'step' as const,
    buttonKind: 'transition' as const,
    buttonId: BUTTON,
    buttonName: 'Выдано в печать',
    sourceKind: 'task' as const,
    sourceId: TASK,
    actorId: AUTHOR,
    cascade: false,
  },
};

function event(overrides: Record<string, unknown> = {}): DomainEvent<Record<string, unknown>> {
  return {
    id: '00000000-0000-4000-8000-000000000209',
    type: WORKFLOW_EVENTS.STEP_MESSAGE,
    actorId: AUTHOR,
    payload: { ...payload, ...overrides },
    createdAt: new Date().toISOString(),
  };
}

function setup(
  options: {
    member?: boolean;
    members?: { userId: string }[];
    projectId?: string | null;
    snapshot?: {
      taskId: string;
      number: number;
      title: string;
      stageName: string;
      outcome: 'success' | 'cancelled' | 'rejected' | null;
      text: string;
    } | null;
  } = {},
) {
  const writes = {
    allocateSeqs: vi.fn(async () => 9n),
    insertMessage: vi.fn<(data: { payload: Record<string, unknown> }) => Promise<unknown>>(
      async () => ({
        id: 'msg-1',
        conversationId: CONVERSATION,
        seq: 9n,
        text: payload.text,
      }),
    ),
    touchLastMessageAt: vi.fn(async () => void 0),
  };
  const eventBus = { emit: vi.fn(async () => void 0) };
  const logger = { setContext: vi.fn(), info: vi.fn(), warn: vi.fn() };
  const conversations = {
    listMembers: vi.fn(async () =>
      options.members !== undefined
        ? options.members
        : options.member === false
          ? []
          : [{ userId: AUTHOR }],
    ),
  };
  const taskChat = { sync: vi.fn(async () => CONVERSATION) };
  const letterChat = { sync: vi.fn(async () => CONVERSATION) };
  const projectChat = { sync: vi.fn(async () => CONVERSATION) };
  const tasks = {
    projectIdOf: vi.fn(async () => (options.projectId === undefined ? PROJECT : options.projectId)),
    publicProjectIdOf: vi.fn(async () =>
      options.projectId === undefined ? PROJECT : options.projectId,
    ),
  };
  const letters = {
    projectIdOf: vi.fn(async () => (options.projectId === undefined ? PROJECT : options.projectId)),
    publicProjectIdOf: vi.fn(async () =>
      options.projectId === undefined ? PROJECT : options.projectId,
    ),
  };
  const origins = { resultSnapshot: vi.fn(async () => options.snapshot ?? null) };
  const service = new WorkflowStepMessageService(
    { run: (fn: (tx: unknown) => unknown) => fn({}) } as never,
    taskChat as never,
    letterChat as never,
    projectChat as never,
    writes as never,
    { toFreshDto: vi.fn(async () => ({ id: 'msg-1' })) } as never,
    conversations as never,
    { revealHidden: vi.fn(async () => void 0) } as never,
    { applyMessageSent: vi.fn(async () => void 0) } as never,
    eventBus as never,
    { isEnabled: vi.fn(async () => true) } as never,
    tasks as never,
    origins as never,
    letters as never,
    logger as never,
  );
  return {
    service,
    writes,
    eventBus,
    logger,
    taskChat,
    letterChat,
    projectChat,
    tasks,
    letters,
    origins,
  };
}

describe('шаг «Написать в чат» (#634)', () => {
  it('пишет блок step_message в чат задачи с ключом идемпотентности', async () => {
    const { service, writes, eventBus } = setup();
    await service.post(event());

    expect(writes.insertMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: CONVERSATION,
        authorId: AUTHOR,
        kind: 'step_message',
        text: payload.text,
        clientMessageId: 'workflow-step:00000000-0000-4000-8000-000000000209',
        payload: {
          kind: 'step_message',
          text: payload.text,
          buttonName: 'Выдано в печать',
          source: 'step',
          sourceKind: 'task',
          sourceId: TASK,
        },
      }),
      expect.anything(),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      'chat.message_sent',
      expect.objectContaining({ conversationId: CONVERSATION, authorId: AUTHOR }),
      expect.anything(),
    );
  });

  it('итог «записи события» (#463) — цитата задачи в блоке, потолки контракта', async () => {
    const { service, writes, origins } = setup({
      snapshot: {
        taskId: EVENT_TASK,
        number: 12,
        title: 'Д'.repeat(201),
        stageName: 'С'.repeat(41),
        outcome: 'success',
        text: 'Комплект собран — проверьте состав',
      },
    });

    await service.post(event({ eventRecord: { kind: 'task', id: EVENT_TASK } }));

    // Снимок берётся клиентом транзакции записи (gotcha realtime: без второго
    // соединения пула), а не мимо неё.
    expect(origins.resultSnapshot).toHaveBeenCalledWith(EVENT_TASK, expect.anything());
    const [data] = writes.insertMessage.mock.calls[0]!;
    expect(data.payload.eventResult).toEqual({
      taskId: EVENT_TASK,
      number: 12,
      title: 'Д'.repeat(200),
      stageName: 'С'.repeat(40),
      outcome: 'success',
      text: 'Комплект собран — проверьте состав',
    });
  });

  it('без записи события блок едет как раньше — без eventResult', async () => {
    const { service, writes, origins } = setup();

    await service.post(event());

    expect(origins.resultSnapshot).not.toHaveBeenCalled();
    const [data] = writes.insertMessage.mock.calls[0]!;
    expect(data.payload).not.toHaveProperty('eventResult');
  });

  it('задачи-поручения уже нет (удалена) — блок без eventResult', async () => {
    const { service, writes, origins } = setup({ snapshot: null });

    await service.post(event({ eventRecord: { kind: 'task', id: EVENT_TASK } }));

    expect(origins.resultSnapshot).toHaveBeenCalledWith(EVENT_TASK, expect.anything());
    const [data] = writes.insertMessage.mock.calls[0]!;
    expect(data.payload).not.toHaveProperty('eventResult');
  });

  it('повтор доставки события не дублирует сообщение (client_message_id)', async () => {
    const { service, writes, eventBus } = setup();
    writes.insertMessage.mockResolvedValueOnce(null as never);
    await service.post(event());
    expect(writes.touchLastMessageAt).not.toHaveBeenCalled();
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('чат письма: record_chat и recordKind=letter идут в беседу письма', async () => {
    const { service, writes, letterChat, taskChat } = setup();
    await service.post(event({ recordKind: 'letter' }));
    expect(letterChat.sync).toHaveBeenCalledWith(TASK, AUTHOR);
    expect(taskChat.sync).not.toHaveBeenCalled();
    expect(writes.insertMessage).toHaveBeenCalled();
  });

  it('канал проекта: задача → проект записи → канал проекта', async () => {
    const { service, writes, projectChat, tasks } = setup();
    await service.post(event({ to: 'project_channel' }));
    expect(tasks.publicProjectIdOf).toHaveBeenCalledWith(TASK);
    expect(projectChat.sync).toHaveBeenCalledWith(PROJECT, AUTHOR);
    expect(writes.insertMessage).toHaveBeenCalled();
  });

  it('канал проекта у задачи без проекта — warn, сообщения нет', async () => {
    const { service, writes, logger } = setup({ projectId: null });
    await service.post(event({ to: 'project_channel' }));
    expect(writes.insertMessage).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
  });

  it('канал проекта письма: проект записи спрашивает read-порт письма', async () => {
    const { service, writes, projectChat, tasks, letters } = setup();
    await service.post(event({ to: 'project_channel', recordKind: 'letter' }));
    expect(letters.publicProjectIdOf).toHaveBeenCalledWith(TASK);
    expect(tasks.publicProjectIdOf).not.toHaveBeenCalled();
    expect(projectChat.sync).toHaveBeenCalledWith(PROJECT, AUTHOR);
    expect(writes.insertMessage).toHaveBeenCalled();
  });

  it('канал проекта письма без проекта — warn, сообщения нет', async () => {
    const { service, writes, logger, projectChat } = setup({ projectId: null });
    await service.post(event({ to: 'project_channel', recordKind: 'letter' }));
    expect(projectChat.sync).not.toHaveBeenCalled();
    expect(writes.insertMessage).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
  });

  it('автор вне беседы у ручной кнопки — блок не пишется (#741)', async () => {
    const { service, writes, logger } = setup({ members: [{ userId: OTHER_MEMBER }] });
    await service.post(event());
    expect(writes.allocateSeqs).not.toHaveBeenCalled();
    expect(writes.insertMessage).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
  });

  it('битый payload — warn без записи', async () => {
    const { service, writes, logger } = setup();
    await service.post(event({ authorId: undefined }));
    expect(writes.insertMessage).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
  });

  it('SEC-11: конфиденциальная/ограниченная запись (publicProjectIdOf=null) не публикует в общий канал проекта', async () => {
    const kit = setup();
    (kit.tasks as Record<string, unknown>).publicProjectIdOf = vi.fn().mockResolvedValue(null);
    await kit.service.post(event({ to: 'project_channel' }));
    expect(kit.projectChat.sync).not.toHaveBeenCalled();
    expect(kit.writes.insertMessage).not.toHaveBeenCalled();
    expect(kit.logger.warn).toHaveBeenCalled();
  });

  it('SEC-11 (W13-3): eventResult из другого проекта не прикрепляется к каналу проекта A', async () => {
    const OTHER_PROJECT = '00000000-0000-4000-8000-000000000999';
    const kit = setup({
      snapshot: {
        taskId: EVENT_TASK,
        number: 42,
        title: 'Секретный итог',
        stageName: 'Закрыта',
        outcome: 'success',
        text: 'Секретные детали',
      },
    });
    (kit.tasks as Record<string, unknown>).publicProjectIdOf = vi.fn(async (id: string) =>
      id === EVENT_TASK ? OTHER_PROJECT : PROJECT,
    );
    await kit.service.post(
      event({
        to: 'project_channel',
        recordKind: 'project',
        recordId: PROJECT,
        eventRecord: { kind: 'task', id: EVENT_TASK },
      }),
    );
    const insertedPayload = kit.writes.insertMessage.mock.calls[0]![0].payload;
    expect(insertedPayload['eventResult']).toBeUndefined();
  });
});
