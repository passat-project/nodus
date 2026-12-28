import { createReadStream } from 'node:fs';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  attachmentPreviewKind,
  ErrorCode,
  FILE_EVENTS,
  isFinalState,
  isPdfDerivativeCandidate,
  TASK_EVENTS,
  type AuthUser,
  type TaskAttachment,
  type TaskAttachmentAddedPayload,
  type TaskAttachmentRemovedPayload,
  type TaskAttachmentUploadSource,
} from '@nodus/contracts';

import {
  DOCUMENT_URL_TTL_SECONDS,
  SignedUrlService,
} from '../../../core/crypto/signed-url.service.js';
import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { safeFileName } from '../../../core/http/safe-file-name.js';
import {
  FILE_OBJECT_READER,
  type FileObjectReader,
} from '../../../core/ports/file-object-reader.port.js';
import { FILE_STORAGE, type FileStorage } from '../../../core/ports/file-storage.port.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { actorRoles, audienceIds } from '../access/task-access.js';
import { resolveTaskAccess, TaskProjectRights } from '../access/task-project-rights.js';
import { ResultsRepository } from '../activity/results.repository.js';
import { filterActiveTaskAudience } from '../tasks/task-project-move.guard.js';
import { TasksQueryService } from '../tasks/tasks-query.service.js';
import { TasksRepository } from '../tasks/tasks.repository.js';
import { TaskAttachmentsRepository } from './task-attachments.repository.js';
import {
  assertAttachmentFileSize,
  assertAttachmentUploadLimit,
  assertResultAttachmentDeletable,
  assertTaskVisibleInTx,
  isProjectSecretFailClosed,
} from './task-attachments-privacy.helper.js';
import type { UploadedTaskFile } from './task-attachment-upload.js';

/** Окно подавления системной строки чата при создании задачи с файлами (5 минут, Р4). */
const CREATE_SILENT_WINDOW_MS = 5 * 60 * 1000;

/**
 * Сервис управления вложениями карточки задачи (#495, Р1–Р5):
 * - загрузка 1 файла (`0..200 МиБ`, ≤20 на задачу, `FOR UPDATE tasks`, откат S3 в `catch`);
 * - атомарное удаление через `FILE_STORAGE.trash(..., { beforeMutate })` с fallback-транзакцией
 *   при уже удалённом `FileObject` (обязательный `tasksRepo.lock` + проверки прав и закрытости);
 * - тихое подавление системной строки при `source === 'create'` автором в первые 5 минут;
 * - постановка OCR для неконфиденциальных задач вне секретных проектов.
 */
@Injectable()
export class TaskAttachmentsService {
  constructor(
    private readonly attachments: TaskAttachmentsRepository,
    private readonly tasksRepo: TasksRepository,
    private readonly tasksQuery: TasksQueryService,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly signedUrls: SignedUrlService,
    @Inject(FILE_STORAGE) private readonly fileStorage: FileStorage,
    @Inject(FILE_OBJECT_READER) private readonly fileReader: FileObjectReader,
    @Inject(USER_PROFILE_READER) private readonly userProfiles: UserProfileReader,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
    @Optional() private readonly projectRights?: TaskProjectRights,
    @Optional() private readonly resultsRepo?: ResultsRepository,
  ) {}

  /**
   * Быстрая предпроверка видимости, незакрытости и прав на загрузку:
   * вызывается контроллером ДО чтения multipart-потока на диск (защита от дискового DoS `/tmp`).
   */
  async assertCanUpload(user: AuthUser, taskId: string): Promise<void> {
    const visible = await this.tasksQuery.visibleRow(user, taskId);
    if (isFinalState(visible.systemState)) {
      throw new DomainException(ErrorCode.TASK_CLOSED_ATTACHMENTS, 'Task is closed');
    }
    const preAccess = await this.computeAccess(user, visible);
    if (!preAccess.canUploadAttachments) {
      throw DomainException.forbidden('Cannot upload attachments to this task');
    }
  }

  /** Загружает один файл в задачу и возвращает готовый DTO `TaskAttachment`. */
  async upload(
    user: AuthUser,
    taskId: string,
    input: { source: TaskAttachmentUploadSource; batchId?: string; file: UploadedTaskFile },
  ): Promise<TaskAttachment> {
    assertAttachmentFileSize(input.file.size);

    // Быстрая проверка видимости, закрытости и прав ДО записи в S3.
    await this.assertCanUpload(user, taskId);

    const cleanName = safeFileName(input.file.name);
    const stream = createReadStream(input.file.path);
    let saved: Awaited<ReturnType<FileStorage['save']>>;
    try {
      saved = await this.fileStorage.save(
        {
          ownerId: user.id,
          name: cleanName,
          mime: input.file.mime,
          size: input.file.size,
        },
        stream,
      );
    } finally {
      if (!stream.destroyed) stream.destroy();
    }

    let created: Awaited<ReturnType<TaskAttachmentsRepository['create']>>;
    try {
      created = await this.txRunner.run(async (tx) => {
        await this.tasksRepo.lock(tx, taskId);
        const task = await this.tasksRepo.findPressRecord(taskId, tx);
        if (!task || task.deletedAt !== null) throw DomainException.notFound('Task not found');
        await assertTaskVisibleInTx(this.projects, user, task, tx);
        if (isFinalState(task.systemState)) {
          throw new DomainException(ErrorCode.TASK_CLOSED_ATTACHMENTS, 'Task is closed');
        }
        const access = await this.computeAccess(user, task, tx);
        if (!access.canUploadAttachments) {
          throw DomainException.forbidden('Cannot upload attachments to this task');
        }
        const isResultScope = input.source === 'result';
        await assertAttachmentUploadLimit(
          taskId,
          isResultScope,
          {
            attachments: this.attachments,
            resultsRepo: this.resultsRepo,
          },
          tx,
        );
        const sortOrder = isResultScope ? 0 : await this.attachments.nextSortOrder(taskId, tx);
        const row = await this.attachments.create(
          {
            taskId,
            fileId: saved.fileId,
            uploadedById: user.id,
            sortOrder,
            scope: isResultScope ? 'result' : 'card',
          },
          tx,
        );

        const audience = await filterActiveTaskAudience(
          this.projects,
          task,
          audienceIds(task, [user.id]),
          tx,
          [user.id],
        );

        const isSecretProject = await isProjectSecretFailClosed(this.projects, task.projectId, tx);
        // Файлы результата не спамят строкой `task_files_changed` — они приходят в `task_result_set` (#1848).
        const silent =
          isResultScope ||
          (input.source === 'create' &&
            user.id === task.creatorId &&
            Date.now() - task.createdAt.getTime() <= CREATE_SILENT_WINDOW_MS);

        const payload: TaskAttachmentAddedPayload = {
          taskId: task.id,
          number: task.number,
          audience,
          attachmentId: row.id,
          fileId: saved.fileId,
          name: cleanName,
          mime: input.file.mime,
          size: input.file.size,
          ...(input.batchId ? { batchId: input.batchId } : {}),
          ...(silent ? { silent: true } : {}),
        };
        await this.eventBus.emit(tx, TASK_EVENTS.ATTACHMENT_ADDED, payload, {
          actorId: user.id,
          aggregateType: 'task',
          aggregateId: task.id,
        });

        if (!task.confidential && !isSecretProject) {
          await this.eventBus.emit(
            tx,
            FILE_EVENTS.OCR_REQUESTED,
            { fileId: saved.fileId, sourceKind: 'document' },
            { actorId: user.id, aggregateType: 'file', aggregateId: saved.fileId },
          );
        }

        return row;
      });
    } catch (error) {
      await this.fileStorage.remove([saved.fileId]).catch(() => undefined);
      throw error;
    }

    // Пост-коммитная сборка DTO: сбой `resolveUserRef` не должен откатывать уже закоммиченный файл в SILO.
    const userRef = await this.resolveUserRef(user.id);
    const previewKind = attachmentPreviewKind(cleanName, input.file.mime);
    return {
      id: created.id,
      fileId: saved.fileId,
      name: cleanName,
      mime: input.file.mime,
      size: input.file.size,
      previewKind,
      url: this.signedUrls.fileContentUrl(saved.fileId, {
        version: 1,
        ttlSeconds: DOCUMENT_URL_TTL_SECONDS,
      }),
      pdfUrl:
        previewKind === 'office' && isPdfDerivativeCandidate(cleanName)
          ? this.signedUrls.fileDerivativeUrl(saved.fileId, 'pdf')
          : null,
      uploadedBy: userRef,
      canDelete: true,
      createdAt: created.createdAt.toISOString(),
    };
  }

  /** Атомарно снимает привязку вложения и переводит файл в 30-дневную корзину. */
  async remove(user: AuthUser, taskId: string, attachmentId: string): Promise<void> {
    await this.tasksQuery.visibleRow(user, taskId);
    const existing = await this.attachments.findById(taskId, attachmentId);
    if (!existing) throw DomainException.notFound('Task attachment not found');

    // Имя файла читаем до удаления (в корзине `fileReader.refs` уже вернёт пусто).
    const preRefs = await this.fileReader.refs([existing.fileId]);
    const fileName = preRefs[0]?.name;

    let detachedInTrash = false;
    if (typeof this.fileStorage.trash === 'function') {
      const trashResult = await this.fileStorage.trash([existing.fileId], {
        deletedBy: user.id,
        reason: 'attachment_detached',
        beforeMutate: async (tx) => {
          await this.detachInLockedTx(tx, user, taskId, existing, fileName, false);
          detachedInTrash = true;
        },
      });
      if (detachedInTrash || trashResult.affectedIds.length > 0) return;
    }

    // Fallback: `file_objects` уже в корзине/очищен (affectedIds.length === 0) —
    // обязательно берём лок задачи, проверяем `!isFinalState` и `canDelete` (Р5).
    await this.txRunner.run(async (tx) => {
      await this.detachInLockedTx(tx, user, taskId, existing, undefined, true);
    });
  }

  /** Выполняет проверку прав/видимости/закрытости под `FOR UPDATE tasks`, мягко открепляет `task_attachments` и эмитит событие. */
  private async detachInLockedTx(
    tx: TransactionClient,
    user: AuthUser,
    taskId: string,
    attachment: { id: string; fileId: string; uploadedById: string; scope?: string },
    fileName: string | undefined,
    silentFallback: boolean,
  ): Promise<void> {
    await this.tasksRepo.lock(tx, taskId);
    const task = await this.tasksRepo.findPressRecord(taskId, tx);
    if (!task || task.deletedAt !== null) throw DomainException.notFound('Task not found');
    await assertTaskVisibleInTx(this.projects, user, task, tx);
    if (isFinalState(task.systemState)) {
      throw new DomainException(ErrorCode.TASK_CLOSED_ATTACHMENTS, 'Task is closed');
    }
    const access = await this.computeAccess(user, task, tx);
    const canDelete =
      access.canDeleteAnyAttachment ||
      (access.canUploadAttachments && attachment.uploadedById === user.id);
    if (!canDelete) throw DomainException.forbidden('Cannot delete this task attachment');

    await assertResultAttachmentDeletable(taskId, attachment, this.resultsRepo, tx);

    const detached = await this.attachments.detachById(attachment.id, tx);
    if (detached === 0) throw DomainException.notFound('Task attachment not found');

    const audience = await filterActiveTaskAudience(
      this.projects,
      task,
      audienceIds(task, [user.id]),
      tx,
      [user.id],
    );

    // Удаление черновых файлов результата не должно светить их имя в общем чате задачи (#1848).
    const silent = silentFallback || !fileName || attachment.scope === 'result';
    const payload: TaskAttachmentRemovedPayload = {
      taskId: task.id,
      number: task.number,
      audience,
      attachmentId: attachment.id,
      fileId: attachment.fileId,
      ...(fileName ? { name: fileName } : {}),
      ...(silent ? { silent: true } : {}),
    };
    await this.eventBus.emit(tx, TASK_EVENTS.ATTACHMENT_REMOVED, payload, {
      actorId: user.id,
      aggregateType: 'task',
      aggregateId: task.id,
    });
  }

  private async computeAccess(
    user: AuthUser,
    task: {
      creatorId: string;
      assigneeId: string;
      projectId: string | null;
      systemState: string;
      confidential?: boolean;
      typeId?: string | null;
      participants: readonly { userId: string; role: string }[];
    },
    tx?: TransactionClient,
  ) {
    const baseRoles = actorRoles(task, user.id);
    const roles = this.projectRights
      ? await this.projectRights.supplement(baseRoles, user.id, task.projectId, tx)
      : baseRoles;
    return resolveTaskAccess(this.projectRights, user, roles, task, undefined, tx);
  }

  private async resolveUserRef(userId: string) {
    const found = (await this.userProfiles.findRefs([userId])).find((r) => r.id === userId);
    return (
      found ?? { id: userId, displayName: 'Сотрудник', avatarUrl: null, status: 'active' as const }
    );
  }
}
