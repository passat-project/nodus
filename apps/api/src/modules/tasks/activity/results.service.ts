import { Inject, Injectable, Optional } from '@nestjs/common';
import type { AuthUser, TaskResult, TaskResultCreateBody } from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { actorRoles, taskAccess } from '../access/task-access.js';
import { TaskProjectRights } from '../access/task-project-rights.js';
import { TasksQueryService } from '../tasks/tasks-query.service.js';
import { CHAT_MESSAGE_ACCESS, type ChatMessageAccess } from '../../chat/message-access.port.js';
import { WORKFLOW_PRESS, type WorkflowPress } from '../../workflows/press/workflow-press.port.js';
import { ResultRevisions } from './result-revisions.js';
import { ResultsRepository } from './results.repository.js';

/** Результат задачи: append-only ревизии (текущий — последняя); пишут
 *  постановщик, ответственный, соисполнители (canCheck). */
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
  ) {}

  async list(user: AuthUser, taskId: string): Promise<TaskResult[]> {
    await this.query.visibleRow(user, taskId);
    const rows = await this.repo.listRecent(taskId, 50);
    const refs = new Map(
      (await this.profiles.findRefs(rows.map((r) => r.authorId))).map((r) => [r.id, r]),
    );
    return rows.map((r) => ({
      id: r.id,
      text: r.text,
      messageIds: r.messageIds as string[],
      attachmentIds: r.attachmentIds as string[],
      author: refs.get(r.authorId) ?? { id: r.authorId, displayName: '—', avatarUrl: null },
      createdAt: r.createdAt.toISOString(),
    }));
  }

  async add(user: AuthUser, taskId: string, body: TaskResultCreateBody): Promise<TaskResult> {
    const row = await this.query.visibleRow(user, taskId);
    const baseRoles = actorRoles(row, user.id);
    const roles = this.projectRights
      ? await this.projectRights.supplement(baseRoles, user.id, row.projectId)
      : baseRoles;
    if (!taskAccess(roles, user.permissions).canCheck) {
      throw DomainException.forbidden('Result change not allowed');
    }
    const messageIds = [...new Set(body.messageIds ?? [])];
    const attachmentIds = [...new Set(body.attachmentIds ?? [])];
    // Закрепить можно только видимое автору сообщение ИЗ БЕСЕДЫ САМОЙ
    // задачи (иначе результат стал бы ссылкой в чужую переписку, видимой
    // всем, кто видит задачу — security-гейты #37 и #252). Один батч-запрос
    // вместо N вызовов порта (#380), чтение — в транзакции записи (gotcha
    // realtime: чтение мимо tx-клиента занимает второе соединение пула).
    const created = await this.txRunner.run(async (tx) => {
      const snaps = await this.messages.taskMessages(taskId, messageIds, user.id, tx);
      if (snaps.length !== messageIds.length) {
        throw DomainException.notFound('Message not found');
      }
      // Файл итога — вложение выбранного сообщения (#965): чужой id не
      // принимаем, чтобы результат не ссылался на файл вне беседы задачи.
      const allowed = new Set(snaps.flatMap((snap) => snap.attachmentIds));
      if (attachmentIds.some((id) => !allowed.has(id))) {
        throw DomainException.notFound('Attachment not found');
      }
      const created = await this.revisions.create(
        tx,
        user.id,
        row,
        { text: body.text, messageIds, attachmentIds },
        snaps,
      );
      // Результат из блока карточки — тот же результат участника для сбора:
      // таблица «Статусы участников» и CSV должны видеть его без повторного
      // ввода в окне кнопки (#965).
      await this.press.syncResult(tx, 'task', taskId, user.id, {
        text: created.result.text,
        messageIds,
        attachmentIds,
        fileCount: created.fileCount,
        minutes: null,
        date: null,
      });
      return created;
    });
    const [author] = await this.profiles.findRefs([user.id]);
    return {
      id: created.result.id,
      text: created.result.text,
      messageIds,
      attachmentIds,
      author: author ?? { id: user.id, displayName: user.displayName, avatarUrl: null },
      createdAt: created.result.createdAt.toISOString(),
    };
  }
}
