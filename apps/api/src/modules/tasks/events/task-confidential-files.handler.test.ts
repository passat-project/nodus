import { describe, expect, it, vi } from 'vitest';
import {
  FILE_EVENTS,
  PROJECT_EVENTS,
  TASK_EVENTS,
  WORKFLOW_EVENTS,
  type DomainEvent,
} from '@nodus/contracts';

import { TaskConfidentialFilesHandler } from './task-confidential-files.handler.js';

const TASK_ID = '11111111-1111-4111-8111-111111111111';
const FILE_ID = '22222222-2222-4222-8222-222222222222';
const PROJ_ID = '33333333-3333-4333-8333-333333333333';

const event = (
  type: string,
  payload: Record<string, unknown>,
): DomainEvent<Record<string, unknown>> => ({
  id: '99999999-9999-4999-8999-999999999999',
  type,
  actorId: '44444444-4444-4444-8444-444444444444',
  createdAt: new Date().toISOString(),
  payload,
});

describe('TaskConfidentialFilesHandler (#495)', () => {
  it('task.deleted отправляет файлы задачи в 30-дневную корзину', async () => {
    const fileStorage = {
      trash: vi.fn(async () => ({ affectedCount: 1, freedBytes: 10, affectedIds: [FILE_ID] })),
    };
    const handler = new TaskConfidentialFilesHandler(
      { findFileIdsByTask: vi.fn(async () => [FILE_ID]) } as never,
      { findPressRecord: vi.fn() } as never,
      { run: vi.fn(async (fn: (tx: unknown) => unknown) => fn({})) } as never,
      { emit: vi.fn() } as never,
      fileStorage as never,
      { refs: vi.fn(async () => []) } as never,
      { purgeByFileIds: vi.fn(async () => 0) } as never,
    );

    await handler.handle(event(TASK_EVENTS.DELETED, { taskId: TASK_ID }));
    expect(fileStorage.trash).toHaveBeenCalledWith([FILE_ID], {
      deletedBy: '44444444-4444-4444-8444-444444444444',
      reason: 'attachment_detached',
    });
  });

  it('перенос задачи в секретный проект зачищает file_text_* через FILE_TEXT_PURGER', async () => {
    const textPurger = { purgeByFileIds: vi.fn(async () => 1) };
    const eventBus = { emit: vi.fn() };
    const handler = new TaskConfidentialFilesHandler(
      { findFileIdsByTask: vi.fn(async () => [FILE_ID]) } as never,
      {
        findPressRecord: vi.fn(async () => ({
          id: TASK_ID,
          deletedAt: null,
          confidential: false,
          projectId: PROJ_ID,
        })),
      } as never,
      { run: vi.fn(async (fn: (tx: unknown) => unknown) => fn({})) } as never,
      eventBus as never,
      { trash: vi.fn() } as never,
      {
        refs: vi.fn(async () => [{ id: FILE_ID, name: 'a.pdf', mime: 'application/pdf', size: 1 }]),
      } as never,
      textPurger as never,
      {
        knowledgeStates: vi.fn(
          async () => new Map([[PROJ_ID, { status: 'active', visibility: 'secret', name: 'S' }]]),
        ),
      } as never,
    );

    await handler.handle(event(TASK_EVENTS.UPDATED, { taskId: TASK_ID, fields: ['projectId'] }));
    expect(textPurger.purgeByFileIds).toHaveBeenCalledWith([FILE_ID]);
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('выход из секретности ставит живые файлы на OCR событием file.ocr_requested', async () => {
    const textPurger = { purgeByFileIds: vi.fn(async () => 0) };
    const eventBus = { emit: vi.fn(async () => undefined) };
    const handler = new TaskConfidentialFilesHandler(
      { findFileIdsByTask: vi.fn(async () => [FILE_ID]) } as never,
      {
        findPressRecord: vi.fn(async () => ({
          id: TASK_ID,
          deletedAt: null,
          confidential: false,
          projectId: null,
        })),
      } as never,
      { run: vi.fn(async (fn: (tx: unknown) => unknown) => fn({})) } as never,
      eventBus as never,
      { trash: vi.fn() } as never,
      {
        refs: vi.fn(async () => [{ id: FILE_ID, name: 'a.pdf', mime: 'application/pdf', size: 1 }]),
      } as never,
      textPurger as never,
    );

    await handler.handle(event(TASK_EVENTS.UPDATED, { taskId: TASK_ID, fields: ['confidential'] }));
    expect(textPurger.purgeByFileIds).not.toHaveBeenCalled();
    expect(eventBus.emit).toHaveBeenCalledWith(
      {},
      FILE_EVENTS.OCR_REQUESTED,
      { fileId: FILE_ID, sourceKind: 'document' },
      expect.any(Object),
    );
  });

  it('перевод проекта в секретный (project.updated visibility) очищает OCR всех вложений его задач', async () => {
    const textPurger = { purgeByFileIds: vi.fn(async () => 1) };
    const handler = new TaskConfidentialFilesHandler(
      { findFileIdsByProject: vi.fn(async () => [FILE_ID]) } as never,
      { findPressRecord: vi.fn() } as never,
      { run: vi.fn(async (fn: (tx: unknown) => unknown) => fn({})) } as never,
      { emit: vi.fn() } as never,
      { trash: vi.fn() } as never,
      { refs: vi.fn(async () => []) } as never,
      textPurger as never,
      {
        knowledgeStates: vi.fn(
          async () => new Map([[PROJ_ID, { status: 'active', visibility: 'secret', name: 'S' }]]),
        ),
      } as never,
    );

    await handler.handle(
      event(PROJECT_EVENTS.UPDATED, { projectId: PROJ_ID, fields: ['visibility'] }),
    );
    expect(textPurger.purgeByFileIds).toHaveBeenCalledWith([FILE_ID]);
  });

  it('task.type_changed: перевод в непубличный тип очищает OCR, в публичный — возвращает на OCR (W3-25)', async () => {
    const PRIVATE_TYPE = '55555555-5555-4555-8555-555555555555';
    const PUBLIC_TYPE = '66666666-6666-4666-8666-666666666666';
    expect(TaskConfidentialFilesHandler.eventTypes).toContain(TASK_EVENTS.TYPE_CHANGED);

    const textPurger = { purgeByFileIds: vi.fn(async () => 1) };
    const eventBus = { emit: vi.fn(async () => undefined) };
    const findPressRecord = vi
      .fn()
      .mockResolvedValueOnce({
        id: TASK_ID,
        typeId: PRIVATE_TYPE,
        deletedAt: null,
        confidential: false,
        projectId: null,
      })
      .mockResolvedValueOnce({
        id: TASK_ID,
        typeId: PUBLIC_TYPE,
        deletedAt: null,
        confidential: false,
        projectId: null,
      });
    const handler = new TaskConfidentialFilesHandler(
      { findFileIdsByTask: vi.fn(async () => [FILE_ID]) } as never,
      { findPressRecord } as never,
      { run: vi.fn(async (fn: (tx: unknown) => unknown) => fn({})) } as never,
      eventBus as never,
      { trash: vi.fn() } as never,
      {
        refs: vi.fn(async () => [{ id: FILE_ID, name: 'a.pdf', mime: 'application/pdf', size: 1 }]),
      } as never,
      textPurger as never,
      undefined,
      { nonPublicTaskTypeIds: vi.fn(async () => [PRIVATE_TYPE]) } as never,
    );

    await handler.handle(event(TASK_EVENTS.TYPE_CHANGED, { taskId: TASK_ID }));
    expect(textPurger.purgeByFileIds).toHaveBeenCalledWith([FILE_ID]);
    expect(eventBus.emit).not.toHaveBeenCalled();

    textPurger.purgeByFileIds.mockClear();
    await handler.handle(event(TASK_EVENTS.TYPE_CHANGED, { taskId: TASK_ID }));
    expect(textPurger.purgeByFileIds).not.toHaveBeenCalled();
    expect(eventBus.emit).toHaveBeenCalledWith(
      {},
      FILE_EVENTS.OCR_REQUESTED,
      { fileId: FILE_ID, sourceKind: 'document' },
      expect.any(Object),
    );
  });

  it('workflow.type_updated: перевод типа задачи в непубличный очищает OCR вложений всех задач этого типа', async () => {
    const PRIVATE_TYPE = '55555555-5555-4555-8555-555555555555';
    const PUBLIC_TYPE = '66666666-6666-4666-8666-666666666666';
    expect(TaskConfidentialFilesHandler.eventTypes).toContain(WORKFLOW_EVENTS.TYPE_UPDATED);

    const findFileIdsByTaskType = vi.fn(async () => [FILE_ID]);
    const textPurger = { purgeByFileIds: vi.fn(async () => 1) };
    const handler = new TaskConfidentialFilesHandler(
      { findFileIdsByTaskType } as never,
      { findPressRecord: vi.fn() } as never,
      { run: vi.fn(async (fn: (tx: unknown) => unknown) => fn({})) } as never,
      { emit: vi.fn() } as never,
      { trash: vi.fn() } as never,
      { refs: vi.fn(async () => []) } as never,
      textPurger as never,
      undefined,
      { nonPublicTaskTypeIds: vi.fn(async () => [PRIVATE_TYPE]) } as never,
    );

    // Правка имени типа не запускает чистку OCR.
    await handler.handle(
      event(WORKFLOW_EVENTS.TYPE_UPDATED, { typeId: PRIVATE_TYPE, fields: ['name'] }),
    );
    expect(findFileIdsByTaskType).not.toHaveBeenCalled();
    expect(textPurger.purgeByFileIds).not.toHaveBeenCalled();

    // Публичный тип при смене access также не чистит OCR.
    await handler.handle(
      event(WORKFLOW_EVENTS.TYPE_UPDATED, { typeId: PUBLIC_TYPE, fields: ['config.access'] }),
    );
    expect(findFileIdsByTaskType).not.toHaveBeenCalled();
    expect(textPurger.purgeByFileIds).not.toHaveBeenCalled();

    // Непубличный тип при смене config.access / config.taskVisibility зачищает OCR всех вложений задач типа.
    await handler.handle(
      event(WORKFLOW_EVENTS.TYPE_UPDATED, {
        typeId: PRIVATE_TYPE,
        fields: ['config.taskVisibility'],
      }),
    );
    expect(findFileIdsByTaskType).toHaveBeenCalledWith(PRIVATE_TYPE);
    expect(textPurger.purgeByFileIds).toHaveBeenCalledWith([FILE_ID]);
  });

  it('task.result_updated / task.result_deleted: гарантированно отправляет в корзину только откреплённые detachedFileIds (#1848)', async () => {
    const LIVE_FILE = '77777777-7777-4777-8777-777777777777';
    const trash = vi.fn(async () => ({ affectedIds: [FILE_ID] }));
    const findLiveFileIds = vi.fn(async () => new Set([LIVE_FILE]));
    const handler = new TaskConfidentialFilesHandler(
      { findLiveFileIds } as never,
      { findPressRecord: vi.fn() } as never,
      { run: vi.fn() } as never,
      { emit: vi.fn() } as never,
      { trash } as never,
      { refs: vi.fn() } as never,
      { purgeByFileIds: vi.fn() } as never,
    );

    await handler.handle(
      event(TASK_EVENTS.RESULT_DELETED, {
        taskId: TASK_ID,
        detachedFileIds: [FILE_ID, LIVE_FILE],
      }),
    );
    expect(findLiveFileIds).toHaveBeenCalledWith([FILE_ID, LIVE_FILE]);
    expect(trash).toHaveBeenCalledWith([FILE_ID], {
      deletedBy: '44444444-4444-4444-8444-444444444444',
      reason: 'attachment_detached',
    });
  });
});
