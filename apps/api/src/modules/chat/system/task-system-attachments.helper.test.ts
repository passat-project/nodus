import {
  TASK_EVENTS,
  type DomainEvent,
  type TaskAttachmentAddedPayload,
  type TaskAttachmentRemovedPayload,
} from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import type { TaskChatService } from '../task-chat/task-chat.service.js';
import type { SystemMessageService } from './system-message.service.js';
import {
  handleTaskAttachmentAdded,
  handleTaskAttachmentRemoved,
  type TaskAttachmentSystemDeps,
} from './task-system-attachments.helper.js';

const TASK_ID = '11111111-1111-4111-8111-111111111111';
const ATT_ID = '22222222-2222-4222-8222-222222222222';
const FILE_ID = '33333333-3333-4333-8333-333333333333';
const ACTOR_ID = '44444444-4444-4444-8444-444444444444';
const CONV_ID = '55555555-5555-4555-8555-555555555555';
const EVENT_ID = '66666666-6666-4666-8666-666666666666';
const BATCH_ID = '77777777-7777-4777-8777-777777777777';

/** Создаёт мок зависимостей для публикации системных сообщений о файлах задачи. */
function makeDeps(conversationId: string | null = CONV_ID) {
  const taskChat = { sync: vi.fn(async () => conversationId) };
  const systemMessages = {
    upsertTaskFilesBatch: vi.fn(async () => undefined),
    post: vi.fn(async () => undefined),
  };
  return {
    taskChat,
    systemMessages,
    deps: {
      taskChat: taskChat as unknown as TaskChatService,
      systemMessages: systemMessages as unknown as SystemMessageService,
    } satisfies TaskAttachmentSystemDeps,
  };
}

/** Собирает событие добавления вложения в задачу. */
function makeAddedEvent(
  over: Partial<TaskAttachmentAddedPayload> = {},
): DomainEvent<TaskAttachmentAddedPayload> {
  return {
    id: EVENT_ID,
    type: TASK_EVENTS.ATTACHMENT_ADDED,
    actorId: ACTOR_ID,
    createdAt: '2026-12-15T10:00:00.000Z',
    payload: {
      taskId: TASK_ID,
      number: 10,
      audience: [ACTOR_ID],
      attachmentId: ATT_ID,
      fileId: FILE_ID,
      name: 'plan.pdf',
      mime: 'application/pdf',
      size: 2048,
      batchId: BATCH_ID,
      ...over,
    },
  };
}

/** Собирает событие удаления вложения из задачи. */
function makeRemovedEvent(
  over: Partial<TaskAttachmentRemovedPayload> = {},
): DomainEvent<TaskAttachmentRemovedPayload> {
  return {
    id: EVENT_ID,
    type: TASK_EVENTS.ATTACHMENT_REMOVED,
    actorId: ACTOR_ID,
    createdAt: '2026-12-15T10:00:00.000Z',
    payload: {
      taskId: TASK_ID,
      number: 10,
      audience: [ACTOR_ID],
      attachmentId: ATT_ID,
      fileId: FILE_ID,
      name: 'plan.pdf',
      ...over,
    },
  };
}

describe('task-system-attachments.helper (#495)', () => {
  it('handleTaskAttachmentAdded пропускает silent=true или отсутствующие fileId/name', async () => {
    const { deps, taskChat, systemMessages } = makeDeps();

    await handleTaskAttachmentAdded(TASK_ID, makeAddedEvent({ silent: true }), deps);
    await handleTaskAttachmentAdded(TASK_ID, makeAddedEvent({ fileId: '' }), deps);
    await handleTaskAttachmentAdded(TASK_ID, makeAddedEvent({ name: '' }), deps);

    expect(taskChat.sync).not.toHaveBeenCalled();
    expect(systemMessages.upsertTaskFilesBatch).not.toHaveBeenCalled();
  });

  it('handleTaskAttachmentAdded пропускает событие, если conversationId === null', async () => {
    const { deps, taskChat, systemMessages } = makeDeps(null);

    await handleTaskAttachmentAdded(TASK_ID, makeAddedEvent(), deps);

    expect(taskChat.sync).toHaveBeenCalledWith(TASK_ID, ACTOR_ID);
    expect(systemMessages.upsertTaskFilesBatch).not.toHaveBeenCalled();
  });

  it('handleTaskAttachmentAdded вызывает upsertTaskFilesBatch для нормального события', async () => {
    const { deps, systemMessages } = makeDeps();

    await handleTaskAttachmentAdded(TASK_ID, makeAddedEvent(), deps);

    expect(systemMessages.upsertTaskFilesBatch).toHaveBeenCalledWith({
      conversationId: CONV_ID,
      taskId: TASK_ID,
      eventId: EVENT_ID,
      actorId: ACTOR_ID,
      batchId: BATCH_ID,
      file: { fileId: FILE_ID, name: 'plan.pdf', mime: 'application/pdf', size: 2048 },
    });
  });

  it('handleTaskAttachmentRemoved пропускает silent=true и conversationId === null', async () => {
    const silentMock = makeDeps();
    await handleTaskAttachmentRemoved(TASK_ID, makeRemovedEvent({ silent: true }), silentMock.deps);
    expect(silentMock.taskChat.sync).not.toHaveBeenCalled();
    expect(silentMock.systemMessages.post).not.toHaveBeenCalled();

    const noConvMock = makeDeps(null);
    await handleTaskAttachmentRemoved(TASK_ID, makeRemovedEvent(), noConvMock.deps);
    expect(noConvMock.taskChat.sync).toHaveBeenCalledWith(TASK_ID, ACTOR_ID);
    expect(noConvMock.systemMessages.post).not.toHaveBeenCalled();
  });

  it('handleTaskAttachmentRemoved публикует системный блок removed для нормального события', async () => {
    const { deps, systemMessages } = makeDeps();

    await handleTaskAttachmentRemoved(TASK_ID, makeRemovedEvent(), deps);

    expect(systemMessages.post).toHaveBeenCalledWith({
      conversationId: CONV_ID,
      eventId: EVENT_ID,
      actorId: ACTOR_ID,
      block: {
        kind: 'system',
        event: 'task_files_changed',
        entity: 'task',
        action: 'removed',
        files: [{ fileId: FILE_ID, name: 'plan.pdf' }],
      },
    });
  });
});
