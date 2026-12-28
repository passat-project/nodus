import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  isFinalState,
  TASK_EVENTS,
  type AuthUser,
  type Paginated,
  type TaskResult,
  type TaskResultCreateBody,
  type TaskResultDeleteResponse,
  type TaskResultUpdateBody,
} from '@nodus/contracts';
import { z } from 'zod';

import { SignedUrlService } from '../../../core/crypto/signed-url.service.js';
import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { decodeCursor } from '../../../core/pagination/cursor.util.js';
import {
  FILE_OBJECT_READER,
  type FileObjectReader,
} from '../../../core/ports/file-object-reader.port.js';
import { FILE_STORAGE, type FileStorage } from '../../../core/ports/file-storage.port.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { CHAT_MESSAGE_ACCESS, type ChatMessageAccess } from '../../chat/message-access.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { WORKFLOW_PRESS, type WorkflowPress } from '../../workflows/press/workflow-press.port.js';
import { actorRoles, buildTaskAccessOptions, taskAccess } from '../access/task-access.js';
import { TaskProjectRights } from '../access/task-project-rights.js';
import { TaskAttachmentsRepository } from '../attachments/task-attachments.repository.js';
import { TasksQueryService } from '../tasks/tasks-query.service.js';
import { TasksRepository } from '../tasks/tasks.repository.js';
import {
  buildResultsPage,
  hydrateTaskResultFiles,
  toTaskResultDto,
  type TaskResultRowLike,
} from './result-files.helper.js';
import { ResultRevisions } from './result-revisions.js';
import {
  assertTaskResultFilesExist,
  finishResultMutation,
  loadModifiableResult,
  prepareResultUpdate,
  trashDetachedResultFiles,
} from './results-mutation.helper.js';
import {
  executeResultAddTx,
  executeResultRemoveTx,
  loadLockedTaskForResult,
  syncPressLatestResult,
  validateResultUpdateAttachments,
} from './results-tx.helper.js';
import { ResultsRepository } from './results.repository.js';

const resultCursorSchema = z.object({ c: z.iso.datetime(), id: z.uuid() });
const DEFAULT_RESULTS_LIMIT = 50;
const MAX_RESULTS_LIMIT = 100;

/**
 * Результаты задачи (#380, #965, #1848):
 * - курсорный список всех живых итогов (без потолка в 50 записей);
 * - добавление нового итога с прямыми файлами и/или сообщениями чата;
 * - редактирование и мягкое удаление итога с правами автора/руководителя и очисткой неиспользуемых файлов.
 */
@Injectable()
export class ResultsService {
  constructor(
    private readonly repo: ResultsRepository,
    private readonly txRunner: TransactionRunner,
    private readonly query: TasksQueryService,
    private readonly revisions: ResultRevisions,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    @Inject(CHAT_MESSAGE_ACCESS) private readonly messages: ChatMessageAccess,
    @Inject(WORKFLOW_PRESS) private readonly press: WorkflowPress,
    @Optional() private readonly projectRights?: TaskProjectRights,
    @Optional() private readonly attachments?: TaskAttachmentsRepository,
    @Optional() @Inject(FILE_OBJECT_READER) private readonly fileReader?: FileObjectReader,
    @Optional() private readonly signedUrls?: SignedUrlService,
    @Optional() @Inject(FILE_STORAGE) private readonly fileStorage?: FileStorage,
    @Optional() private readonly tasksRepo?: TasksRepository,
    @Optional() private readonly eventBus?: EventBus,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
  ) {}

  /** Курсорная страница живых итогов задачи (свежие первыми, без потолка 50). */
  async list(
    user: AuthUser,
    taskId: string,
    cursor?: string,
    limit = DEFAULT_RESULTS_LIMIT,
  ): Promise<Paginated<TaskResult>> {
    const row = await this.query.visibleRow(user, taskId);
    const access = await this.accessFor(user, row);
    const safeLimit = Math.min(Math.max(1, limit), MAX_RESULTS_LIMIT);
    const decoded = cursor ? decodeCursor(cursor, resultCursorSchema) : undefined;
    const rows = await this.repo.listPage(taskId, {
      cursor: decoded ? { createdAt: new Date(decoded.c), id: decoded.id } : undefined,
      limit: safeLimit,
    });
    return buildResultsPage(
      taskId,
      rows,
      safeLimit,
      access,
      user.id,
      { profiles: this.profiles, files: this.fileDeps() },
      { isClosed: isFinalState(row.systemState) },
    );
  }

  /** Добавляет новую запись результата задачи с поддержкой сообщений чата и прямых файлов. */
  async add(user: AuthUser, taskId: string, body: TaskResultCreateBody): Promise<TaskResult> {
    const row = await this.freshVisibleRow(user, taskId);
    const { created, hydratedFiles, messageIds, attachmentIds, fileIds, closed } =
      await this.txRunner.run((tx) =>
        executeResultAddTx(
          tx,
          { taskId, user, fallbackRow: row, body },
          {
            tasksRepo: this.tasksRepo,
            projects: this.projects,
            projectRights: this.projectRights,
            messages: this.messages,
            attachments: this.attachments,
            revisions: this.revisions,
            press: this.press,
            files: this.fileDeps(),
          },
        ),
      );

    const [author] = await this.profiles.findRefs([user.id]);
    return {
      id: created.result.id,
      text: created.result.text,
      messageIds,
      attachmentIds,
      fileIds,
      files: hydratedFiles,
      author: author ?? { id: user.id, displayName: user.displayName, avatarUrl: null },
      createdAt: created.result.createdAt.toISOString(),
      updatedAt: null,
      canEdit: true,
      canDelete: !(closed && fileIds.length > 0),
    };
  }

  /** Редактирует существующий живой итог (автор при живом `canCheck`, либо `canEdit` на задаче). */
  async update(
    user: AuthUser,
    taskId: string,
    resultId: string,
    body: TaskResultUpdateBody,
  ): Promise<TaskResult> {
    const row = await this.freshVisibleRow(user, taskId);
    let trashCandidates: string[] = [];

    const { updated, filesMap, access, isClosed } = await this.txRunner.run(async (tx) => {
      const { task, access } = await loadLockedTaskForResult(tx, taskId, user, row, {
        tasksRepo: this.tasksRepo,
        projects: this.projects,
        projectRights: this.projectRights,
      });
      const existing = await loadModifiableResult(
        taskId,
        resultId,
        access,
        user.id,
        this.repo,
        tx,
        'Result edit not allowed',
      );
      const { patch, addedFileIds, removedFileIds, existingMessageIds, validateAttachmentIds } =
        prepareResultUpdate(existing, body, task.systemState);
      if (validateAttachmentIds.length > 0) {
        await validateResultUpdateAttachments(
          taskId,
          user.id,
          existingMessageIds,
          validateAttachmentIds,
          this.messages,
          tx,
        );
      }
      if (addedFileIds.length > 0) {
        await assertTaskResultFilesExist(taskId, addedFileIds, this.attachments, tx);
      }
      const updated = await this.repo.update(tx, existing.id, patch);
      trashCandidates = await finishResultMutation(
        tx,
        {
          eventType: TASK_EVENTS.RESULT_UPDATED,
          task,
          resultId: existing.id,
          actorId: user.id,
          removedFileIds,
        },
        this.mutationDeps(),
      );
      const authorLatest =
        typeof this.repo.findCurrentByAuthor === 'function'
          ? await this.repo.findCurrentByAuthor(taskId, existing.authorId, tx)
          : await this.repo.findCurrent(taskId, tx);
      if (authorLatest?.id === updated.id) {
        await syncPressLatestResult(tx, taskId, existing.authorId, updated, {
          press: this.press,
          messages: this.messages,
          attachments: this.attachments,
        });
      }
      const filesMap = await hydrateTaskResultFiles(taskId, [updated], this.fileDeps(), tx);
      return { updated, filesMap, access, isClosed: isFinalState(task.systemState) };
    });

    await trashDetachedResultFiles(trashCandidates, user.id, this.fileStorage);
    return this.mapResultDto(updated, filesMap, access, user.id, isClosed);
  }

  /** Мягко удаляет итог и возвращает актуальный последний итог + новый счётчик (#1848). */
  async remove(
    user: AuthUser,
    taskId: string,
    resultId: string,
  ): Promise<TaskResultDeleteResponse> {
    const row = await this.freshVisibleRow(user, taskId);
    const { current, resultsCount, filesMap, access, isClosed, trashCandidates } =
      await this.txRunner.run((tx) =>
        executeResultRemoveTx(
          tx,
          { taskId, resultId, user, fallbackRow: row },
          {
            repo: this.repo,
            tasksRepo: this.tasksRepo,
            projects: this.projects,
            projectRights: this.projectRights,
            messages: this.messages,
            attachments: this.attachments,
            press: this.press,
            eventBus: this.eventBus,
            files: this.fileDeps(),
          },
        ),
      );

    await trashDetachedResultFiles(trashCandidates, user.id, this.fileStorage);
    return {
      result: current
        ? await this.mapResultDto(current, filesMap, access, user.id, isClosed)
        : null,
      resultsCount,
    };
  }

  private async freshVisibleRow(user: AuthUser, taskId: string) {
    const freshViewer =
      typeof this.query.viewer === 'function'
        ? await this.query.viewer(user, { freshProjects: true })
        : undefined;
    return this.query.visibleRow(user, taskId, undefined, freshViewer);
  }

  private mutationDeps() {
    return {
      repo: this.repo,
      attachments: this.attachments,
      eventBus: this.eventBus,
      projects: this.projects,
    };
  }

  private async mapResultDto(
    row: TaskResultRowLike,
    filesMap: Map<string, TaskResult['files'][number]>,
    access: { canEdit: boolean; canCheck: boolean },
    userId: string,
    isClosed?: boolean,
  ): Promise<TaskResult> {
    const [author] = await this.profiles.findRefs([row.authorId]);
    return toTaskResultDto(
      row,
      author ?? { id: row.authorId, displayName: '—', avatarUrl: null },
      filesMap,
      access,
      userId,
      { isClosed },
    );
  }

  private fileDeps() {
    return {
      attachments: this.attachments,
      fileReader: this.fileReader,
      signedUrls: this.signedUrls,
    };
  }

  private async accessFor(
    user: AuthUser,
    row: {
      creatorId: string;
      assigneeId: string;
      projectId: string | null;
      systemState: string;
      confidential?: boolean;
      typeId?: string | null;
      participants: readonly { userId: string; role: string }[];
    },
  ) {
    const baseRoles = actorRoles(row, user.id);
    const roles = this.projectRights
      ? await this.projectRights.supplement(baseRoles, user.id, row.projectId)
      : baseRoles;
    const opts =
      typeof this.projectRights?.accessOptions === 'function'
        ? await this.projectRights.accessOptions(user, row)
        : buildTaskAccessOptions(row);
    return taskAccess(roles, user.permissions, opts);
  }
}
