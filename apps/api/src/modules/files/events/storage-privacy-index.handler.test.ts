import { describe, expect, it, vi } from 'vitest';
import {
  CORRESPONDENCE_EVENTS,
  KB_EVENTS,
  PROJECT_EVENTS,
  REPORT_EVENTS,
  TASK_EVENTS,
  WORKFLOW_EVENTS,
  type DomainEvent,
} from '@nodus/contracts';

import { collectDispatcherHandlers } from '../../../core/events/event-dispatcher.config.js';
import type { StorageIndexService } from '../admin/storage-index.service.js';
import type { StorageMaintenanceQueue } from '../admin/storage-maintenance.queue.js';
import { StoragePrivacyIndexHandler } from './storage-privacy-index.handler.js';

/** Создаёт доменное событие для проверки обработчика индекса приватности. */
function makeEvent(type: string, payload?: Record<string, unknown>): DomainEvent {
  return { type, payload } as DomainEvent;
}

/** Собирает зависимости и экземпляр StoragePrivacyIndexHandler. */
function buildHandler(withQueue = true) {
  const indexService = {
    reindexFileIds: vi.fn(async () => 1),
    reindexAll: vi.fn(async () => ({ indexedCount: 1, indexedAt: '2026-12-20T00:00:00.000Z' })),
  };
  const maintenanceQueue = {
    enqueueReindexFiles: vi.fn(async () => true),
    enqueueReindexAll: vi.fn(async () => true),
  };
  const handler = new StoragePrivacyIndexHandler(
    indexService as unknown as StorageIndexService,
    withQueue ? (maintenanceQueue as unknown as StorageMaintenanceQueue) : undefined,
  );
  return { handler, indexService, maintenanceQueue };
}

describe('StoragePrivacyIndexHandler', () => {
  it('объявляет корректное имя, статические подписки и регистрируется в EventDispatcher', () => {
    const { handler } = buildHandler();
    expect(handler.name).toBe('files.storage-privacy-index');
    expect(StoragePrivacyIndexHandler.eventTypes).toEqual([
      CORRESPONDENCE_EVENTS.LETTER_UPDATED,
      CORRESPONDENCE_EVENTS.LETTER_REGISTERED,
      CORRESPONDENCE_EVENTS.LETTER_DELETED,
      TASK_EVENTS.UPDATED,
      TASK_EVENTS.TYPE_CHANGED,
      WORKFLOW_EVENTS.TYPE_UPDATED,
      PROJECT_EVENTS.UPDATED,
      KB_EVENTS.SPACE_ACCESS_CHANGED,
      KB_EVENTS.SPACE_ARCHIVED,
      KB_EVENTS.SPACE_RESTORED,
      KB_EVENTS.SPACE_LINKED,
      KB_EVENTS.SPACE_UNLINKED,
      KB_EVENTS.PAGE_PUBLISHED,
      KB_EVENTS.PAGE_ARCHIVED,
      KB_EVENTS.PAGE_RESTORED,
      KB_EVENTS.PAGE_MOVED,
      REPORT_EVENTS.ACCESS_CHANGED,
      REPORT_EVENTS.DELETED,
    ]);
    const { handlers } = collectDispatcherHandlers([{ instance: handler as never }]);
    for (const eventType of StoragePrivacyIndexHandler.eventTypes) {
      expect(handlers.get(eventType)).toContain(handler);
    }
  });

  it('LETTER_UPDATED без смены confidential или projectId не запускает переиндексацию', async () => {
    const { handler, indexService, maintenanceQueue } = buildHandler();
    await handler.handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_UPDATED, {
        changes: [{ field: 'subject' }],
        confidential: false,
        fileIds: ['f-1'],
      }),
    );
    await handler.handle(makeEvent(CORRESPONDENCE_EVENTS.LETTER_UPDATED, undefined));
    expect(maintenanceQueue.enqueueReindexFiles).not.toHaveBeenCalled();
    expect(maintenanceQueue.enqueueReindexAll).not.toHaveBeenCalled();
    expect(indexService.reindexFileIds).not.toHaveBeenCalled();
    expect(indexService.reindexAll).not.toHaveBeenCalled();
  });

  it('LETTER_UPDATED с fileIds запускает и точечную, и полную переиндексацию (для вложений чата)', async () => {
    const withQueue = buildHandler(true);
    await withQueue.handler.handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_UPDATED, {
        confidential: true,
        fileIds: ['f-1', 'f-2'],
      }),
    );
    expect(withQueue.maintenanceQueue.enqueueReindexFiles).toHaveBeenCalledWith(['f-1', 'f-2']);
    expect(withQueue.maintenanceQueue.enqueueReindexAll).toHaveBeenCalledTimes(1);
    expect(withQueue.indexService.reindexFileIds).not.toHaveBeenCalled();

    const direct = buildHandler(false);
    await direct.handler.handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_UPDATED, {
        changes: [{ field: 'projectId' }],
        fileIds: ['f-3'],
      }),
    );
    expect(direct.indexService.reindexFileIds).toHaveBeenCalledWith(['f-3']);
    expect(direct.indexService.reindexAll).toHaveBeenCalledWith({ silentIfBusy: true });
  });

  it('LETTER_UPDATED без fileIds запускает полную переиндексацию', async () => {
    const { handler, maintenanceQueue } = buildHandler(true);
    await handler.handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_UPDATED, {
        changes: [{ field: 'confidential' }],
        fileIds: [],
      }),
    );
    expect(maintenanceQueue.enqueueReindexAll).toHaveBeenCalledTimes(1);
  });

  it('TASK_EVENTS.UPDATED реагирует только на смену confidential или projectId (формат fields)', async () => {
    const { handler, maintenanceQueue } = buildHandler(true);
    await handler.handle(makeEvent(TASK_EVENTS.UPDATED, { fields: ['title'] }));
    expect(maintenanceQueue.enqueueReindexAll).not.toHaveBeenCalled();

    await handler.handle(makeEvent(TASK_EVENTS.UPDATED, { fields: ['confidential'] }));
    await handler.handle(makeEvent(TASK_EVENTS.UPDATED, { fields: ['projectId'] }));
    expect(maintenanceQueue.enqueueReindexAll).toHaveBeenCalledTimes(2);
  });

  it('TASK_EVENTS.TYPE_CHANGED и WORKFLOW_EVENTS.TYPE_UPDATED (видимость) ставят полную переиндексацию (W3-25)', async () => {
    const { handler, maintenanceQueue } = buildHandler(true);
    await handler.handle(makeEvent(TASK_EVENTS.TYPE_CHANGED, { taskId: 't-1' }));
    expect(maintenanceQueue.enqueueReindexAll).toHaveBeenCalledTimes(1);

    // Незначимое поле типа процесса игнорируется.
    await handler.handle(makeEvent(WORKFLOW_EVENTS.TYPE_UPDATED, { fields: ['name'] }));
    expect(maintenanceQueue.enqueueReindexAll).toHaveBeenCalledTimes(1);

    await handler.handle(makeEvent(WORKFLOW_EVENTS.TYPE_UPDATED, { fields: ['config.access'] }));
    await handler.handle(
      makeEvent(WORKFLOW_EVENTS.TYPE_UPDATED, { fields: ['config.taskVisibility'] }),
    );
    await handler.handle(
      makeEvent(WORKFLOW_EVENTS.TYPE_UPDATED, { changes: [{ field: 'taskVisibility' }] }),
    );
    expect(maintenanceQueue.enqueueReindexAll).toHaveBeenCalledTimes(4);
  });

  it('PROJECT_EVENTS.UPDATED реагирует только на смену visibility (формат fields и прямого поля)', async () => {
    const { handler, maintenanceQueue } = buildHandler(true);
    await handler.handle(makeEvent(PROJECT_EVENTS.UPDATED, { fields: ['name'] }));
    expect(maintenanceQueue.enqueueReindexAll).not.toHaveBeenCalled();

    await handler.handle(makeEvent(PROJECT_EVENTS.UPDATED, { visibility: 'secret' }));
    await handler.handle(makeEvent(PROJECT_EVENTS.UPDATED, { fields: ['visibility'] }));
    expect(maintenanceQueue.enqueueReindexAll).toHaveBeenCalledTimes(2);
  });

  it('LETTER_DELETED запускает точечную и полную переиндексацию при fileIds, иначе только полную', async () => {
    const { handler, maintenanceQueue } = buildHandler(true);
    await handler.handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_DELETED, { fileIds: ['f-del-1', 'f-del-2'] }),
    );
    expect(maintenanceQueue.enqueueReindexFiles).toHaveBeenCalledWith(['f-del-1', 'f-del-2']);
    expect(maintenanceQueue.enqueueReindexAll).toHaveBeenCalledTimes(1);

    await handler.handle(makeEvent(CORRESPONDENCE_EVENTS.LETTER_DELETED, {}));
    expect(maintenanceQueue.enqueueReindexAll).toHaveBeenCalledTimes(2);
  });

  it('LETTER_REGISTERED с полем fileIds ставит только точечную переиндексацию или пропускает пустой список', async () => {
    const { handler, maintenanceQueue, indexService } = buildHandler(true);
    await handler.handle(makeEvent(CORRESPONDENCE_EVENTS.LETTER_REGISTERED, { fileIds: ['f1'] }));
    expect(maintenanceQueue.enqueueReindexFiles).toHaveBeenCalledWith(['f1']);
    expect(maintenanceQueue.enqueueReindexAll).not.toHaveBeenCalled();

    maintenanceQueue.enqueueReindexFiles.mockClear();
    await handler.handle(makeEvent(CORRESPONDENCE_EVENTS.LETTER_REGISTERED, { fileIds: [] }));
    expect(maintenanceQueue.enqueueReindexFiles).not.toHaveBeenCalled();
    expect(maintenanceQueue.enqueueReindexAll).not.toHaveBeenCalled();
    expect(indexService.reindexFileIds).not.toHaveBeenCalled();
    expect(indexService.reindexAll).not.toHaveBeenCalled();
  });

  it('при сбое Redis (false из очереди) делает fallback на reindexFileIds и бросает при ошибке enqueueReindexAll', async () => {
    const { handler, maintenanceQueue, indexService } = buildHandler(true);
    maintenanceQueue.enqueueReindexFiles.mockResolvedValueOnce(false);
    await handler.handle(makeEvent(CORRESPONDENCE_EVENTS.LETTER_REGISTERED, { fileIds: ['f-fb'] }));
    expect(indexService.reindexFileIds).toHaveBeenCalledWith(['f-fb']);

    maintenanceQueue.enqueueReindexAll.mockResolvedValueOnce(false);
    await expect(
      handler.handle(makeEvent(PROJECT_EVENTS.UPDATED, { visibility: 'secret' })),
    ).rejects.toThrow('Очередь обслуживания индекса хранилища недоступна');
  });

  it('прямые события регистрации письма, БЗ (включая PAGE_ARCHIVED) и отчётов (включая DELETED) ставят полную переиндексацию', async () => {
    const directEvents = [
      CORRESPONDENCE_EVENTS.LETTER_REGISTERED,
      CORRESPONDENCE_EVENTS.LETTER_DELETED,
      KB_EVENTS.SPACE_ACCESS_CHANGED,
      KB_EVENTS.SPACE_ARCHIVED,
      KB_EVENTS.SPACE_RESTORED,
      KB_EVENTS.SPACE_LINKED,
      KB_EVENTS.SPACE_UNLINKED,
      KB_EVENTS.PAGE_PUBLISHED,
      KB_EVENTS.PAGE_ARCHIVED,
      KB_EVENTS.PAGE_RESTORED,
      KB_EVENTS.PAGE_MOVED,
      REPORT_EVENTS.ACCESS_CHANGED,
      REPORT_EVENTS.DELETED,
    ];

    const withQueue = buildHandler(true);
    for (const type of directEvents) {
      await withQueue.handler.handle(makeEvent(type, {}));
    }
    expect(withQueue.maintenanceQueue.enqueueReindexAll).toHaveBeenCalledTimes(directEvents.length);

    const direct = buildHandler(false);
    await direct.handler.handle(makeEvent(KB_EVENTS.PAGE_ARCHIVED, {}));
    await direct.handler.handle(makeEvent(REPORT_EVENTS.DELETED, {}));
    expect(direct.indexService.reindexAll).toHaveBeenCalledTimes(2);
    expect(direct.indexService.reindexAll).toHaveBeenCalledWith({ silentIfBusy: true });
  });
});
