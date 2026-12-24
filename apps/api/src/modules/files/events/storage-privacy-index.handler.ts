import { Injectable, Optional } from '@nestjs/common';
import {
  CORRESPONDENCE_EVENTS,
  KB_EVENTS,
  PROJECT_EVENTS,
  REPORT_EVENTS,
  TASK_EVENTS,
  WORKFLOW_EVENTS,
  type DomainEvent,
  type DomainEventHandler,
} from '@nodus/contracts';

import { StorageIndexService } from '../admin/storage-index.service.js';
import { StorageMaintenanceQueue } from '../admin/storage-maintenance.queue.js';

interface ChangeEntry {
  field?: string;
}

interface PrivacyEventPayload {
  fields?: string[];
  changes?: ChangeEntry[];
  fileIds?: string[];
  confidential?: boolean;
  visibility?: string;
}

/**
 * Актуализирует проекцию `file_usage_index` при смене приватности сущностей (#1709):
 * - при наличии `fileIds` в событии запускает точечную переиндексацию;
 * - при смене видимости проекта, прав/статуса БЗ или привязки к проекту/задаче
 *   ставит дедуплицированную фоновую переиндексацию через `StorageMaintenanceQueue`.
 */
@Injectable()
export class StoragePrivacyIndexHandler implements DomainEventHandler {
  static readonly eventTypes = [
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
  ] as const;
  readonly name = 'files.storage-privacy-index';

  constructor(
    private readonly indexService: StorageIndexService,
    @Optional() private readonly maintenanceQueue?: StorageMaintenanceQueue,
  ) {}

  async handle(event: DomainEvent): Promise<void> {
    const payload = (event.payload ?? {}) as PrivacyEventPayload;
    const fields = Array.isArray(payload.fields) ? payload.fields : [];
    const changes = Array.isArray(payload.changes) ? payload.changes : [];
    const hasFileIdsField = Array.isArray(payload.fileIds);
    const hasFileIds = hasFileIdsField && payload.fileIds!.length > 0;

    if (event.type === CORRESPONDENCE_EVENTS.LETTER_UPDATED) {
      const hasStructuredDiff = changes.length > 0 || fields.length > 0;
      const privacyChanged = hasStructuredDiff
        ? fields.includes('confidential') ||
          fields.includes('projectId') ||
          changes.some((c) => c.field === 'confidential' || c.field === 'projectId')
        : payload.confidential !== undefined;
      if (!privacyChanged) return;
      // Мгновенно скрываем/открываем вложения карточки письма и ставим фоновый reindex для вложений чата письма.
      if (hasFileIds) await this.scheduleFiles(payload.fileIds!);
      await this.scheduleFullReindex();
      return;
    }

    if (event.type === CORRESPONDENCE_EVENTS.LETTER_REGISTERED) {
      if (hasFileIdsField) {
        if (hasFileIds) await this.scheduleFiles(payload.fileIds!);
        return;
      }
      await this.scheduleFullReindex();
      return;
    }

    if (event.type === CORRESPONDENCE_EVENTS.LETTER_DELETED) {
      if (hasFileIds) await this.scheduleFiles(payload.fileIds!);
      await this.scheduleFullReindex();
      return;
    }

    if (event.type === TASK_EVENTS.UPDATED) {
      const privacyChanged =
        fields.includes('confidential') ||
        fields.includes('projectId') ||
        changes.some((c) => c.field === 'confidential' || c.field === 'projectId');
      if (!privacyChanged) return;
      await this.scheduleFullReindex();
      return;
    }

    if (event.type === TASK_EVENTS.TYPE_CHANGED) {
      await this.scheduleFullReindex();
      return;
    }

    if (event.type === WORKFLOW_EVENTS.TYPE_UPDATED) {
      const visibilityChanged =
        fields.some(
          (f) => f === 'config.access' || f === 'config.taskVisibility' || f === 'taskVisibility',
        ) ||
        changes.some(
          (c) =>
            c.field === 'config.access' ||
            c.field === 'config.taskVisibility' ||
            c.field === 'taskVisibility',
        );
      if (!visibilityChanged) return;
      await this.scheduleFullReindex();
      return;
    }

    if (event.type === PROJECT_EVENTS.UPDATED) {
      const visibilityChanged =
        payload.visibility !== undefined ||
        fields.includes('visibility') ||
        changes.some((c) => c.field === 'visibility');
      if (!visibilityChanged) return;
      await this.scheduleFullReindex();
      return;
    }

    // Смена прав/архивности/привязки БЗ, публикации/архивации/переноса статей, прав/удаления отчёта.
    await this.scheduleFullReindex();
  }

  private async scheduleFiles(fileIds: readonly string[]): Promise<void> {
    if (this.maintenanceQueue) {
      const ok = await this.maintenanceQueue.enqueueReindexFiles(fileIds);
      if (ok) return;
    }
    // Fail-closed fallback напрямую по PG при недоступности Redis/очереди (#1709).
    await this.indexService.reindexFileIds(fileIds);
  }

  private async scheduleFullReindex(): Promise<void> {
    if (this.maintenanceQueue) {
      const ok = await this.maintenanceQueue.enqueueReindexAll();
      if (!ok) {
        // Не проглатываем смену приватности при сбое Redis — EventDispatcher повторит доставку.
        throw new Error('Очередь обслуживания индекса хранилища недоступна');
      }
      return;
    }
    await this.indexService.reindexAll({ silentIfBusy: true });
  }
}
