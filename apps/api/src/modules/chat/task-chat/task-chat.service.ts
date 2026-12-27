import { Inject, Injectable, Optional } from '@nestjs/common';
import { CHAT_EVENTS } from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { AiPrivacyContext } from '../../../core/privacy/ai-privacy-context.js';
import {
  PROJECT_CHAT_READER,
  type ProjectChatReader,
} from '../../projects/ports/project-reader.port.js';
import { TASK_CHAT_READER, type TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import {
  activeProjectRosterIds,
  isActiveProjectRosterMember,
} from '../conversations/roster-active.helper.js';
import { TaskChatRepository } from './task-chat.repository.js';

/**
 * Чат задачи = беседа мессенджера `type='task'` (канон владельца #252: «у
 * нас не должно поддерживаться 2 или более чатов»). Состав = участники
 * задачи (read-порт TASK_CHAT_READER): постановщик — owner, остальные —
 * member; новый наблюдатель — без звука (Битрикс24). Синхронизация
 * идемпотентна и вызывается обработчиками task.* и GET by-task (беседа
 * старой задачи создаётся при первом открытии).
 */
@Injectable()
export class TaskChatService {
  constructor(
    private readonly repo: TaskChatRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Inject(TASK_CHAT_READER) private readonly tasks: TaskChatReader,
    @Optional() @Inject(PROJECT_CHAT_READER) private readonly projects?: ProjectChatReader,
  ) {}

  /** Привести беседу задачи к составу задачи; null — задачи нет (удалена):
   *  состав беседы распускается — чат удалённой задачи пропадает из вкладки
   *  «Чаты задач и писем» у всех (история остаётся в БД). Первое чтение
   *  состава — ДО транзакции (AUD-022: порт без tx занял бы второе соединение
   *  пула внутри транзакции); повторное чтение под блокировкой беседы — гейт
   *  #252: sync со старым составом не вернул бы выбывшего участника. */
  async sync(
    taskId: string,
    actorId: string | null,
    opts?: { unmuteUserId?: string; touchIfUnchanged?: boolean; createIfMissing?: boolean },
  ): Promise<string | null> {
    const createIfMissing = opts?.createIfMissing !== false;
    const [preRoster, preEntity] = createIfMissing
      ? await Promise.all([
          this.tasks.roster(taskId),
          this.tasks.projectIdAndClosed
            ? this.tasks.projectIdAndClosed(taskId)
            : Promise.resolve(null),
        ])
      : [null, null];
    return this.txRunner.run(async (tx) => {
      let id = await this.repo.find(tx, taskId);
      let created = false;
      if (!id) {
        if (!createIfMissing || !preRoster) return null;
        ({ id, created } = await this.repo.findOrCreate(
          tx,
          taskId,
          preRoster.creatorId,
          preEntity?.projectId ?? null,
          preEntity?.closed ?? false,
        ));
      }
      await this.repo.lock(tx, id);
      const current = await this.repo.members(tx, id);
      // Порт не принимает tx: читаем последовательно, чтобы занимать не более 1 доп. соединения пула
      // одновременно с транзакцией (исключает pool starvation при малом `DATABASE_POOL_MAX`, #1709).
      const roster = await this.tasks.roster(taskId);
      const entity = this.tasks.projectIdAndClosed
        ? await this.tasks.projectIdAndClosed(taskId)
        : null;
      if (!roster) {
        await this.repo.syncEntityState(tx, id, entity?.projectId ?? null, true);
        await this.removeMembers(tx, id, current, actorId);
        return null;
      }
      const syncRes = entity
        ? await this.repo.syncEntityState(tx, id, entity.projectId, entity.closed)
        : null;
      const entityChanged =
        typeof syncRes === 'boolean' ? syncRes : Boolean(syncRes && syncRes.changed);
      const previousProjectId =
        syncRes && typeof syncRes === 'object' ? syncRes.previousProjectId : null;
      const currentSet = new Set(current);
      const desired = new Set(roster.members.map((m) => m.userId));
      const added = await this.repo.addMembers(
        tx,
        id,
        roster.members
          .filter((m) => !currentSet.has(m.userId))
          .map((m) => ({
            userId: m.userId,
            role: m.userId === roster.creatorId ? 'owner' : 'member',
            muted: opts?.unmuteUserId === m.userId ? false : m.muted,
          })),
      );
      if (opts?.unmuteUserId && desired.has(opts.unmuteUserId)) {
        await this.repo.unmuteMember(tx, id, opts.unmuteUserId);
      }
      const meta = { actorId, aggregateType: 'conversation', aggregateId: id };
      if (created) {
        await this.eventBus.emit(
          tx,
          CHAT_EVENTS.CONVERSATION_CREATED,
          {
            conversationId: id,
            type: 'task',
            title: null,
            createdBy: roster.creatorId,
            memberIds: added,
          },
          meta,
        );
      } else if (added.length > 0) {
        await this.eventBus.emit(
          tx,
          CHAT_EVENTS.MEMBER_ADDED,
          { conversationId: id, userIds: added, role: 'member' },
          meta,
        );
      }
      const removedIds = current.filter((userId) => !desired.has(userId));
      if (!created && entityChanged) {
        await this.eventBus.emit(
          tx,
          CHAT_EVENTS.CONVERSATION_UPDATED,
          { conversationId: id, taskChanged: true },
          meta,
        );
        if (entity && previousProjectId !== entity.projectId) {
          await this.emitTransferProjectActivity(
            tx,
            id,
            previousProjectId,
            entity.projectId,
            [...desired],
            actorId,
          );
        }
      } else if (
        !created &&
        opts?.touchIfUnchanged &&
        added.length === 0 &&
        removedIds.length === 0
      ) {
        // Смена ответственного среди уже состоящих в беседе участников не меняет
        // ростер, но обновляет `TaskRef.assignee` в списках и шапке чата (#1585).
        await this.eventBus.emit(
          tx,
          CHAT_EVENTS.CONVERSATION_UPDATED,
          { conversationId: id, taskChanged: true },
          meta,
        );
      }
      await this.removeMembers(tx, id, removedIds, actorId);
      return id;
    });
  }

  /** Обновляет `project_id`, `entity_closed` и состав существующей беседы задачи атомарно
   *  в одной транзакции (#456, #1510, #1794): при закрытии задачи закрытого проекта внешние
   *  участники удаляются из чата вместе с флагом `entity_closed`, идемпотентно при ретраях outbox. */
  async syncEntityState(
    taskId: string,
    actorId: string | null,
    touchOnNoop = false,
  ): Promise<void> {
    if (typeof this.tasks.roster === 'function') {
      await this.sync(taskId, actorId, { createIfMissing: false, touchIfUnchanged: touchOnNoop });
      return;
    }
    const entity = this.tasks.projectIdAndClosed
      ? await this.tasks.projectIdAndClosed(taskId)
      : null;
    const nextProjectId = entity?.projectId ?? null;
    await this.txRunner.run(async (tx) => {
      const id = await this.repo.find(tx, taskId);
      if (!id) return;
      const res = await this.repo.syncEntityState(
        tx,
        id,
        nextProjectId,
        entity ? entity.closed : true,
      );
      const changed = typeof res === 'boolean' ? res : res.changed;
      const prevProjectId = typeof res === 'boolean' ? null : res.previousProjectId;
      if (changed || touchOnNoop) {
        await this.eventBus.emit(
          tx,
          CHAT_EVENTS.CONVERSATION_UPDATED,
          { conversationId: id, taskChanged: true },
          { actorId, aggregateType: 'conversation', aggregateId: id },
        );
      }
      if (changed && prevProjectId !== nextProjectId) {
        const members = await this.repo.members(tx, id);
        await this.emitTransferProjectActivity(
          tx,
          id,
          prevProjectId,
          nextProjectId,
          members,
          actorId,
        );
      }
    });
  }

  /** Шлёт `chat.project_activity` затронутым проектам при переносе задачи, фильтруя аудиторию ростером проекта (без утечки секретных проектов). */
  private async emitTransferProjectActivity(
    tx: TransactionClient,
    conversationId: string,
    previousProjectId: string | null,
    nextProjectId: string | null,
    members: readonly string[],
    actorId: string | null,
  ): Promise<void> {
    if (!this.projects || members.length === 0) return;
    const affected = [previousProjectId, nextProjectId].filter(
      (pid): pid is string => pid !== null,
    );
    for (const pid of affected) {
      const roster = await this.projects.roster(pid, tx);
      if (!roster) continue;
      const projectMembers = new Set(activeProjectRosterIds(roster));
      const audience = members.filter((uid) => projectMembers.has(uid));
      if (audience.length === 0) continue;
      await this.eventBus.emit(
        tx,
        CHAT_EVENTS.PROJECT_ACTIVITY,
        { projectId: pid, conversationId, audience },
        { actorId, aggregateType: 'project', aggregateId: pid },
      );
    }
  }

  private async removeMembers(
    tx: TransactionClient,
    conversationId: string,
    userIds: string[],
    actorId: string | null,
  ): Promise<void> {
    await this.repo.removeMembers(tx, conversationId, userIds);
    for (const userId of userIds) {
      await this.eventBus.emit(
        tx,
        CHAT_EVENTS.MEMBER_REMOVED,
        { conversationId, userId, actorId },
        { actorId, aggregateType: 'conversation', aggregateId: conversationId },
      );
    }
  }

  /** Название задачи изменилось: строки списка бесед у участников
   *  перечитываются (ссылка на задачу — read-порт, хранить нечего). */
  async touch(taskId: string, actorId: string | null): Promise<void> {
    await this.txRunner.run(async (tx) => {
      const id = await this.repo.find(tx, taskId);
      if (!id) return;
      await this.eventBus.emit(
        tx,
        CHAT_EVENTS.CONVERSATION_UPDATED,
        { conversationId: id, taskChanged: true },
        { actorId, aggregateType: 'conversation', aggregateId: id },
      );
    });
  }

  /** Последовательно пересинхронизирует беседы задач секретного проекта без перегрузки пула БД (W11-02, #1709). */
  async syncByProject(
    projectId: string,
    actorId: string | null,
    memberUserIds?: readonly string[],
  ): Promise<void> {
    const taskIds = await this.txRunner.run((tx) =>
      this.repo.findTaskIdsByProject(projectId, tx, memberUserIds),
    );
    for (const taskId of taskIds) {
      await this.sync(taskId, actorId);
    }
  }

  /** Беседа задачи для карточки: задача видна И пользователь — её участник,
   *  решающий текущего шага (#433) ЛИБО участник открытого проекта для публичной
   *  неконфиденциальной задачи (выравнивание с «Лентой» проекта `/feed`, #1794):
   *  решающему и читателю из проекта чат открывается `readOnly` (sync не добавляет
   *  в состав). Руководитель по оргструктуре и `task.view_all` без участия в проекте
   *  обсуждение не читают — 404 тем же текстом (без оракула). */
  async openForUser(
    taskId: string,
    user: { id: string; permissions: readonly string[] },
  ): Promise<string> {
    if (AiPrivacyContext.shouldExcludeConfidential()) {
      const denied = this.tasks.confidentialTaskIds
        ? await this.tasks.confidentialTaskIds([taskId])
        : new Set([taskId]);
      if (denied.has(taskId)) throw DomainException.notFound('Task not found');
    }
    const roster = (await this.tasks.canView(taskId, user))
      ? await this.tasks.roster(taskId)
      : null;
    if (!roster) throw DomainException.notFound('Task not found');
    const isMember = roster.members.some((member) => member.userId === user.id);
    const allowed =
      isMember ||
      (await this.tasks.isDecider(taskId, user.id)) ||
      (await this.canOpenViaProjectFeed(taskId, user));
    const id = allowed ? await this.sync(taskId, user.id) : null;
    if (!id) throw DomainException.notFound('Task not found');
    return id;
  }

  /** Проверяет read-only доступ участника открытого проекта к беседе публичной
   *  неконфиденциальной задачи по тем же правилам, что `checkProjectFeedAccess` (#1794). */
  private async canOpenViaProjectFeed(
    taskId: string,
    user: { id: string; permissions: readonly string[] },
  ): Promise<boolean> {
    if (
      !this.projects ||
      !this.tasks.projectIdAndClosed ||
      !this.tasks.confidentialTaskIds ||
      !this.tasks.isPublicToProject
    ) {
      return false;
    }
    const entity = await this.tasks.projectIdAndClosed(taskId);
    if (!entity?.projectId) return false;
    if ((await this.tasks.confidentialTaskIds([taskId])).has(taskId)) return false;
    if (!(await this.tasks.isPublicToProject(taskId))) return false;
    if (!(await this.projects.canView(entity.projectId, user))) return false;
    return isActiveProjectRosterMember(await this.projects.roster(entity.projectId), user.id);
  }
}
