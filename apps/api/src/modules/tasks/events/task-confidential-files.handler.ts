import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  FILE_EVENTS,
  PROJECT_EVENTS,
  TASK_EVENTS,
  WORKFLOW_EVENTS,
  type DomainEvent,
  type DomainEventHandler,
  type ProjectUpdatedPayload,
  type TaskUpdatedPayload,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  FILE_OBJECT_READER,
  type FileObjectReader,
} from '../../../core/ports/file-object-reader.port.js';
import { FILE_STORAGE, type FileStorage } from '../../../core/ports/file-storage.port.js';
import {
  FILE_TEXT_PURGER,
  type FileTextPurger,
} from '../../../core/ports/file-text-purger.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import { TaskAttachmentsRepository } from '../attachments/task-attachments.repository.js';
import { isProjectSecretFailClosed } from '../attachments/task-attachments-privacy.helper.js';
import { TasksRepository } from '../tasks/tasks.repository.js';

/**
 * Хендлер жизненного цикла и приватности вложений задачи (#495, Р5, I-TF5):
 * - на `task.deleted`: переводит файлы задачи в 30-дневную корзину через `FILE_STORAGE.trash`
 *   (at-least-once outbox; доступ закрывается мгновенно в `TaskFileAccess` по `deletedAt`);
 * - на `task.updated` (`projectId`, `confidential`) и `task.type_changed`: читает актуальное
 *   состояние задачи, проекта (fail-closed) и непубличных типов (`nonPublicTaskTypeIds`) →
 *   при приватности очищает OCR/кэш текста через `FILE_TEXT_PURGER`, при выходе из приватности
 *   ставит живые файлы обратно на OCR событием `file.ocr_requested` (форматы фильтрует `files`, I6);
 * - на `project.updated` при смене `visibility`: если проект стал секретным (fail-closed),
 *   очищает OCR/кэш текста вложений всех задач этого проекта (ADR-0050);
 * - на `workflow.type_updated` при смене `config.access` / `config.taskVisibility` /
 *   `taskVisibility`: если тип задачи вошёл в непубличные (`nonPublicTaskTypeIds`),
 *   очищает OCR/кэш текста вложений всех задач этого типа.
 */
@Injectable()
export class TaskConfidentialFilesHandler implements DomainEventHandler<Record<string, unknown>> {
  static readonly eventTypes = [
    TASK_EVENTS.DELETED,
    TASK_EVENTS.UPDATED,
    TASK_EVENTS.TYPE_CHANGED,
    TASK_EVENTS.RESULT_UPDATED,
    TASK_EVENTS.RESULT_DELETED,
    PROJECT_EVENTS.UPDATED,
    WORKFLOW_EVENTS.TYPE_UPDATED,
  ] as const;

  constructor(
    private readonly attachments: TaskAttachmentsRepository,
    private readonly tasksRepo: TasksRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Inject(FILE_STORAGE) private readonly fileStorage: FileStorage,
    @Inject(FILE_OBJECT_READER) private readonly fileReader: FileObjectReader,
    @Inject(FILE_TEXT_PURGER) private readonly textPurger: FileTextPurger,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
    @Optional() @Inject(PROCESS_CATALOG_READER) private readonly catalog?: ProcessCatalogReader,
  ) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (event.type === PROJECT_EVENTS.UPDATED) {
      const payload = event.payload as unknown as ProjectUpdatedPayload;
      const projectId = typeof payload?.projectId === 'string' ? payload.projectId : null;
      const fields = Array.isArray(payload?.fields) ? payload.fields : [];
      if (!projectId || !fields.includes('visibility')) return;
      await this.onProjectVisibilityChanged(projectId);
      return;
    }

    if (event.type === WORKFLOW_EVENTS.TYPE_UPDATED) {
      const typeId = typeof event.payload?.typeId === 'string' ? event.payload.typeId : null;
      const fields = Array.isArray(event.payload?.fields) ? event.payload.fields : [];
      const visibilityChanged = fields.some(
        (field) =>
          field === 'config.access' ||
          field === 'config.taskVisibility' ||
          field === 'taskVisibility',
      );
      if (!typeId || !visibilityChanged) return;
      await this.onTaskTypeVisibilityChanged(typeId);
      return;
    }

    const taskId = typeof event.payload?.taskId === 'string' ? event.payload.taskId : null;
    if (!taskId) return;

    if (event.type === TASK_EVENTS.DELETED) {
      await this.onDeleted(taskId, event.actorId ?? null);
      return;
    }

    if (event.type === TASK_EVENTS.RESULT_UPDATED || event.type === TASK_EVENTS.RESULT_DELETED) {
      await this.onResultFilesDetached(event.payload?.detachedFileIds, event.actorId ?? null);
      return;
    }

    if (event.type === TASK_EVENTS.TYPE_CHANGED) {
      await this.onPrivacyMaybeChanged(taskId, event.actorId ?? null);
      return;
    }

    if (event.type === TASK_EVENTS.UPDATED) {
      const payload = event.payload as unknown as TaskUpdatedPayload;
      const fields = Array.isArray(payload.fields) ? payload.fields : [];
      if (!fields.includes('projectId') && !fields.includes('confidential')) return;
      await this.onPrivacyMaybeChanged(taskId, event.actorId ?? null);
    }
  }

  private async onProjectVisibilityChanged(projectId: string): Promise<void> {
    const isSecret = await isProjectSecretFailClosed(this.projects, projectId);
    if (!isSecret) return;
    const fileIds = await this.attachments.findFileIdsByProject(projectId);
    if (fileIds.length === 0) return;
    await this.textPurger.purgeByFileIds(fileIds);
  }

  /** Очищает OCR-текст вложений всех задач типа, если тип переведён в непубличный. */
  private async onTaskTypeVisibilityChanged(typeId: string): Promise<void> {
    const nonPublicTypeIds = await this.loadNonPublicTypeIds();
    if (!nonPublicTypeIds.has(typeId)) return;
    const fileIds = await this.attachments.findFileIdsByTaskType(typeId);
    if (fileIds.length === 0) return;
    await this.textPurger.purgeByFileIds(fileIds);
  }

  private async onDeleted(taskId: string, actorId: string | null): Promise<void> {
    const fileIds = await this.attachments.findFileIdsByTask(taskId);
    if (fileIds.length === 0 || typeof this.fileStorage.trash !== 'function') return;
    await this.fileStorage.trash(fileIds, {
      deletedBy: actorId,
      reason: 'attachment_detached',
    });
  }

  /** Гарантированная at-least-once отправка откреплённых файлов итога в 30-дневную корзину (#1848). */
  private async onResultFilesDetached(rawFileIds: unknown, actorId: string | null): Promise<void> {
    if (!Array.isArray(rawFileIds) || typeof this.fileStorage.trash !== 'function') return;
    const candidates = rawFileIds.filter(
      (id): id is string => typeof id === 'string' && id.length > 0,
    );
    if (candidates.length === 0) return;
    // Перепроверяем, что файлы действительно больше не имеют активной привязки (на случай повтора/гонки).
    const stillLive = await this.attachments.findLiveFileIds(candidates);
    const toTrash = candidates.filter((id) => !stillLive.has(id));
    if (toTrash.length === 0) return;
    await this.fileStorage.trash(toTrash, {
      deletedBy: actorId,
      reason: 'attachment_detached',
    });
  }

  /** Непубличные типы задач (`restricted` или `access.view !== null`, включая архивные). */
  private async loadNonPublicTypeIds(): Promise<ReadonlySet<string>> {
    const ids = this.catalog?.nonPublicTaskTypeIds
      ? await this.catalog.nonPublicTaskTypeIds()
      : this.catalog?.restrictedTaskTypeIds
        ? await this.catalog.restrictedTaskTypeIds()
        : [];
    return new Set(ids);
  }

  private async onPrivacyMaybeChanged(taskId: string, actorId: string | null): Promise<void> {
    const fileIds = await this.attachments.findFileIdsByTask(taskId);
    if (fileIds.length === 0) return;

    const task = await this.txRunner.run((tx) => this.tasksRepo.findPressRecord(taskId, tx));
    if (!task || task.deletedAt !== null) {
      await this.textPurger.purgeByFileIds(fileIds);
      return;
    }

    const [isSecretProject, nonPublicTypeIds] = await Promise.all([
      isProjectSecretFailClosed(this.projects, task.projectId),
      this.loadNonPublicTypeIds(),
    ]);
    const isNonPublicType = typeof task.typeId === 'string' && nonPublicTypeIds.has(task.typeId);
    if (task.confidential || isSecretProject || isNonPublicType) {
      await this.textPurger.purgeByFileIds(fileIds);
      return;
    }

    // Задача живая, публичного типа, не конфиденциальна и не в секретном проекте — возвращаем живые файлы на OCR.
    const aliveRefs = await this.fileReader.refs(fileIds);
    if (aliveRefs.length === 0) return;
    await this.txRunner.run(async (tx) => {
      for (const ref of aliveRefs) {
        await this.eventBus.emit(
          tx,
          FILE_EVENTS.OCR_REQUESTED,
          { fileId: ref.id, sourceKind: 'document' },
          { actorId, aggregateType: 'file', aggregateId: ref.id },
        );
      }
    });
  }
}
