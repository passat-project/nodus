import { Inject, Injectable, Optional } from '@nestjs/common';
import { CHAT_EVENTS } from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  LETTER_CHAT_READER,
  type LetterChatReader,
} from '../../correspondence/ports/letter-chat-reader.port.js';
import {
  PROJECT_CHAT_READER,
  type ProjectChatReader,
} from '../../projects/ports/project-reader.port.js';
import { LetterChatRepository } from './letter-chat.repository.js';

/**
 * Чат письма = беседа мессенджера `type='letter'` (#55, Р10; канон «один чат
 * на сущность»). Состав = адресат (owner) + участники (`member`); регистратор
 * в чат не входит (В2). Синхронизация идемпотентна и вызывается событиями
 * `correspondence.*` и GET by-letter (беседа старого письма создаётся при
 * первом открытии). До регистрации беседа есть, только если обсуждение
 * начато (участники есть, владелец — создатель, редизайн #56); состав
 * переживает регистрацию — владелец становится адресатом.
 */
@Injectable()
export class LetterChatService {
  constructor(
    private readonly repo: LetterChatRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Inject(LETTER_CHAT_READER) private readonly letters: LetterChatReader,
    @Optional() @Inject(PROJECT_CHAT_READER) private readonly projects?: ProjectChatReader,
  ) {}

  /** Привести беседу к составу письма; null — письма нет либо беседы не
   *  существует (незарегистрированное без участников — состав распускается,
   *  история остаётся). Первое чтение состава — ДО транзакции (AUD-022: порт
   *  без tx занял бы второе соединение пула внутри транзакции); повторное
   *  чтение под блокировкой беседы — гейт #252, как у задач. */
  async sync(
    letterId: string,
    actorId: string | null,
    opts?: { unmuteUserId?: string; touchIfUnchanged?: boolean },
  ): Promise<string | null> {
    const [preRoster, preEntity] = await Promise.all([
      this.letters.roster(letterId),
      this.letters.projectIdAndClosed
        ? this.letters.projectIdAndClosed(letterId)
        : Promise.resolve(null),
    ]);
    return this.txRunner.run(async (tx) => {
      let id = await this.repo.find(tx, letterId);
      let created = false;
      if (!id) {
        if (!preRoster) return null;
        ({ id, created } = await this.repo.findOrCreate(
          tx,
          letterId,
          preRoster.ownerId,
          preEntity?.projectId ?? null,
          preEntity?.closed ?? false,
        ));
      }
      await this.repo.lock(tx, id);
      const current = await this.repo.members(tx, id);
      // Порт не принимает tx: чтение идёт своим соединением внутри tx —
      // известное исключение AUD-022 (зафиксировано в отчёте).
      const [roster, entity] = await Promise.all([
        this.letters.roster(letterId),
        this.letters.projectIdAndClosed
          ? this.letters.projectIdAndClosed(letterId)
          : Promise.resolve(null),
      ]);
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
      // Деактивированный владелец (`ownerActive === false`) не возвращается в `desired` (#1711).
      const desired = new Set([
        ...(roster.ownerActive === false ? [] : [roster.ownerId]),
        ...roster.members.map((member) => member.userId),
      ]);
      const added = await this.repo.addMembers(
        tx,
        id,
        [...desired]
          .filter((userId) => !currentSet.has(userId))
          .map((userId) => ({
            userId,
            role: userId === roster.ownerId ? 'owner' : 'member',
            muted:
              opts?.unmuteUserId === userId
                ? false
                : (roster.members.find((member) => member.userId === userId)?.muted ?? false),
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
            type: 'letter',
            title: null,
            createdBy: roster.ownerId,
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
      if (!created && (entityChanged || opts?.touchIfUnchanged)) {
        await this.eventBus.emit(
          tx,
          CHAT_EVENTS.CONVERSATION_UPDATED,
          { conversationId: id, letterChanged: true },
          meta,
        );
        if (entityChanged && entity && previousProjectId !== entity.projectId) {
          await this.emitTransferProjectActivity(
            tx,
            id,
            previousProjectId,
            entity.projectId,
            [...desired],
            actorId,
          );
        }
      }
      await this.removeMembers(
        tx,
        id,
        current.filter((userId) => !desired.has(userId)),
        actorId,
      );
      return id;
    });
  }

  /** Обновляет `project_id` и `entity_closed` существующей беседы письма (#456, #1510).
   *  При `touchOnNoop=true` (открытая смена стадии без смены `entity_closed`) всё равно уведомляет чат о новом `stageName`. */
  async syncEntityState(
    letterId: string,
    actorId: string | null,
    touchOnNoop = false,
  ): Promise<void> {
    const entity = this.letters.projectIdAndClosed
      ? await this.letters.projectIdAndClosed(letterId)
      : null;
    const nextProjectId = entity?.projectId ?? null;
    await this.txRunner.run(async (tx) => {
      const id = await this.repo.find(tx, letterId);
      if (!id) return;
      const syncRes = await this.repo.syncEntityState(
        tx,
        id,
        nextProjectId,
        entity ? entity.closed : true,
      );
      const changed = typeof syncRes === 'boolean' ? syncRes : syncRes.changed;
      const previousProjectId = typeof syncRes === 'boolean' ? null : syncRes.previousProjectId;
      if (changed || touchOnNoop) {
        await this.eventBus.emit(
          tx,
          CHAT_EVENTS.CONVERSATION_UPDATED,
          { conversationId: id, letterChanged: true },
          { actorId, aggregateType: 'conversation', aggregateId: id },
        );
      }
      if (changed && previousProjectId !== nextProjectId) {
        const members = await this.repo.members(tx, id);
        await this.emitTransferProjectActivity(
          tx,
          id,
          previousProjectId,
          nextProjectId,
          members,
          actorId,
        );
      }
    });
  }

  /** Шлёт `chat.project_activity` затронутым проектам при переносе письма, фильтруя аудиторию ростером проекта (без утечки секретных проектов). */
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
      const projectMembers = new Set([roster.managerId, ...roster.memberIds]);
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

  /** Тема письма изменилась — строки списка бесед перечитываются. */
  async touch(letterId: string, actorId: string | null): Promise<void> {
    await this.txRunner.run(async (tx) => {
      const id = await this.repo.find(tx, letterId);
      if (!id) return;
      await this.eventBus.emit(
        tx,
        CHAT_EVENTS.CONVERSATION_UPDATED,
        { conversationId: id, letterChanged: true },
        { actorId, aggregateType: 'conversation', aggregateId: id },
      );
    });
  }

  /**
   * Пересинхронизация чатов писем, в которых состоят указанные сотрудники (SEC-18):
   * при отзыве `correspondence.register` бывшие сотрудники канцелярии удаляются из
   * бесед незарегистрированных входящих писем.
   */
  async syncForUsers(userIds: readonly string[], actorId: string | null): Promise<void> {
    if (userIds.length === 0) return;
    const letterIds = await this.txRunner.read((db) => this.repo.letterIdsForUsers(db, userIds));
    for (const letterId of letterIds) {
      await this.sync(letterId, actorId);
    }
  }
  /** Беседа письма для карточки: письмо видно И пользователь — участник
   *  (адресат или присоединившийся). Остальным — 404 без оракула. */
  async openForUser(
    letterId: string,
    user: { id: string; permissions: readonly string[] },
  ): Promise<string> {
    const roster = (await this.letters.canView(letterId, user))
      ? await this.letters.roster(letterId)
      : null;
    const member =
      roster !== null &&
      (roster.ownerId === user.id || roster.members.some((item) => item.userId === user.id));
    const id = member ? await this.sync(letterId, user.id) : null;
    if (!id) throw DomainException.notFound('Letter not found');
    return id;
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
}
