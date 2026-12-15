import { describe, expect, it, vi } from 'vitest';
import { FILE_EVENTS, TASK_EVENTS, type DomainEvent } from '@nodus/contracts';

import { FileVersionTaskHandler } from './file-version-task.handler.js';
import { StorageFileTrashedTaskHandler } from './storage-file-trashed-task.handler.js';

const FILE_ID = '11111111-1111-4111-8111-111111111111';
const TASK_ID = '22222222-2222-4222-8222-222222222222';
const ATT_ID = '33333333-3333-4333-8333-333333333333';
const USER_ID = '44444444-4444-4444-8444-444444444444';

const liveLink = {
  id: ATT_ID,
  taskId: TASK_ID,
  fileId: FILE_ID,
  uploadedById: USER_ID,
  task: {
    id: TASK_ID,
    number: 7,
    title: 'Задача',
    systemState: 'in_progress',
    confidential: false,
    projectId: null,
    creatorId: USER_ID,
    assigneeId: USER_ID,
    deletedAt: null,
    participants: [],
  },
};

const ev = <T>(type: string, payload: T): DomainEvent<T> => ({
  id: '99999999-9999-4999-8999-999999999999',
  type,
  actorId: USER_ID,
  createdAt: new Date().toISOString(),
  payload,
});

describe('StorageFileTrashedTaskHandler и FileVersionTaskHandler (#495)', () => {
  it('TRASHED оставляет строки и шлёт тихое removed; PURGED удаляет строки; RESTORED шлёт updated', async () => {
    const attachments = {
      findLiveByFileIds: vi.fn(async () => [liveLink]),
      deleteByFileIds: vi.fn(async () => 1),
    };
    const eventBus = { emit: vi.fn(async () => undefined) };
    const handler = new StorageFileTrashedTaskHandler(
      attachments as never,
      { run: vi.fn(async (fn: (tx: unknown) => unknown) => fn({})) } as never,
      eventBus as never,
    );

    await handler.handle(ev(FILE_EVENTS.TRASHED, { fileIds: [FILE_ID] }));
    expect(attachments.deleteByFileIds).not.toHaveBeenCalled();
    expect(eventBus.emit).toHaveBeenCalledWith(
      {},
      TASK_EVENTS.ATTACHMENT_REMOVED,
      expect.objectContaining({ taskId: TASK_ID, fileId: FILE_ID, silent: true }),
      expect.any(Object),
    );

    eventBus.emit.mockClear();
    await handler.handle(ev(FILE_EVENTS.PURGED, { fileIds: [FILE_ID] }));
    expect(attachments.deleteByFileIds).toHaveBeenCalledWith([FILE_ID], {});
    expect(eventBus.emit).toHaveBeenCalledWith(
      {},
      TASK_EVENTS.ATTACHMENT_REMOVED,
      expect.objectContaining({ taskId: TASK_ID, fileId: FILE_ID, silent: true }),
      expect.any(Object),
    );

    eventBus.emit.mockClear();
    await handler.handle(ev(FILE_EVENTS.RESTORED, { fileIds: [FILE_ID] }));
    expect(eventBus.emit).toHaveBeenCalledWith(
      {},
      TASK_EVENTS.ATTACHMENT_UPDATED,
      expect.objectContaining({ taskId: TASK_ID, fileId: FILE_ID }),
      expect.any(Object),
    );
  });

  it('FileVersionTaskHandler перекладывает file.version_created в task.attachment_updated', async () => {
    const eventBus = { emit: vi.fn(async () => undefined) };
    const handler = new FileVersionTaskHandler(
      { findLiveByFileIds: vi.fn(async () => [liveLink]) } as never,
      { run: vi.fn(async (fn: (tx: unknown) => unknown) => fn({})) } as never,
      eventBus as never,
    );

    await handler.handle(
      ev(FILE_EVENTS.VERSION_CREATED, {
        fileId: FILE_ID,
        version: 2,
        size: 512,
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      }),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      {},
      TASK_EVENTS.ATTACHMENT_UPDATED,
      expect.objectContaining({ taskId: TASK_ID, fileId: FILE_ID, version: 2, size: 512 }),
      expect.any(Object),
    );
  });

  it('StorageFileTrashedTaskHandler работает батчем knowledgeStates и fail-closed без ProjectReader', async () => {
    const projectLink = {
      ...liveLink,
      detachedAt: null,
      task: { ...liveLink.task, projectId: '55555555-5555-4555-8555-555555555555' },
    };
    const eventBus = { emit: vi.fn(async () => undefined) };
    // Без ProjectReader для проектной задачи аудитория схлопывается в [] (fail-closed).
    const failClosedHandler = new StorageFileTrashedTaskHandler(
      { findLiveByFileIds: vi.fn(async () => [projectLink]) } as never,
      { run: vi.fn(async (fn: (tx: unknown) => unknown) => fn({})) } as never,
      eventBus as never,
    );
    await failClosedHandler.handle(ev(FILE_EVENTS.TRASHED, { fileIds: [FILE_ID] }));
    expect(eventBus.emit).toHaveBeenCalledWith(
      {},
      TASK_EVENTS.ATTACHMENT_REMOVED,
      expect.objectContaining({ audience: [] }),
      expect.any(Object),
    );

    // Секретный проект фильтрует аудиторию по участникам проекта, используя батч knowledgeStates.
    eventBus.emit.mockClear();
    const knowledgeStates = vi.fn(
      async () =>
        new Map([
          [
            '55555555-5555-4555-8555-555555555555',
            { status: 'active', visibility: 'secret' as const, name: 'S' },
          ],
        ]),
    );
    const usersWithRoles = vi.fn(async () => [USER_ID]);
    const secretHandler = new StorageFileTrashedTaskHandler(
      { findLiveByFileIds: vi.fn(async () => [projectLink]) } as never,
      { run: vi.fn(async (fn: (tx: unknown) => unknown) => fn({})) } as never,
      eventBus as never,
      { knowledgeStates, usersWithRoles } as never,
    );
    await secretHandler.handle(ev(FILE_EVENTS.TRASHED, { fileIds: [FILE_ID] }));
    expect(knowledgeStates).toHaveBeenCalledTimes(1);
    expect(eventBus.emit).toHaveBeenCalledWith(
      {},
      TASK_EVENTS.ATTACHMENT_REMOVED,
      expect.objectContaining({ audience: [USER_ID] }),
      expect.any(Object),
    );
  });
});
