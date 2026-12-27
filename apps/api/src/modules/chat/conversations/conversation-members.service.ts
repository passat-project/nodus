/**
 * Сервис состава беседы (I5: превышает ориентир 300 строк, так как держит все
 * транзакционные операции под `lockConversation` — add/updateRole/remove/leave —
 * рядом с общим резолвером активных участников и передачей роли `owner`).
 */
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  CHAT_EVENTS,
  ErrorCode,
  Permission,
  type ConversationListItem,
  type ConversationMember,
  type ListConversationMembersQuery,
  type Paginated,
} from '@nodus/contracts';

import { EventBus } from '../../../core/events/event-bus.js';
import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { runPaginatedWithLayoutFallback } from '../../../core/search/layout-fallback.helper.js';
import {
  LETTER_CHAT_READER,
  type LetterChatReader,
} from '../../correspondence/ports/letter-chat-reader.port.js';
import {
  PROJECT_CHAT_READER,
  PROJECT_READER,
  type ProjectChatReader,
  type ProjectReader,
} from '../../projects/ports/project-reader.port.js';
import { TASK_CHAT_READER, type TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import { CONVERSATION_ROLE_RANK } from '../permissions.js';
import { assertConversationVisibleForAi } from './conversation-ai-privacy.js';
import { resolveConversationReadAccess } from './conversation-read-access.helper.js';
import { requireConversationAction } from './conversation-guards.js';
import { ConversationItemMapper } from './conversation-item.mapper.js';
import { mapConversationMembers } from './conversation-members.mapper.js';
import { ConversationsRepository } from './conversations.repository.js';
import { ConversationsWriteRepository } from './conversations-write.repository.js';
import { ConversationMembersRepository } from './conversation-members.repository.js';
import {
  buildMembersPageResult,
  decodeMemberCursor,
  leaveConversation,
} from './conversation-members-leave.helper.js';

/** Лимит участников беседы (README модуля: ≤200). */
export const MAX_MEMBERS = 200;

/**
 * Участники беседы (#186): список с ролями и поиском, добавление (право
 * addMembers — дефолт «любой участник»), смена роли модератора (право
 * manageSettings — владелец), исключение (право removeMembers + иерархия:
 * актёр строго старше цели). Мутации состава — только группы и каналы:
 * состав direct/task/letter фиксирован сущностью (#195). Права — гвардом
 * по матрице беседы (I8); не-члену беседа не видна (404).
 */
@Injectable()
export class ConversationMembersService {
  constructor(
    private readonly repo: ConversationsRepository,
    private readonly writes: ConversationsWriteRepository,
    private readonly memberships: ConversationMembersRepository,
    private readonly items: ConversationItemMapper,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Inject(USER_PROFILE_READER) private readonly userProfiles: UserProfileReader,
    @Optional() @Inject(LETTER_CHAT_READER) private readonly letterChat?: LetterChatReader,
    @Optional() @Inject(TASK_CHAT_READER) private readonly taskChat?: TaskChatReader,
    @Optional() @Inject(PROJECT_READER) private readonly projectReader?: ProjectReader,
    @Optional() @Inject(PROJECT_CHAT_READER) private readonly projectChat?: ProjectChatReader,
  ) {}

  /** Список участников с ролями: участник беседы, решающий задачи (#433) или
   *  читатель «Ленты» проекта (#456, #1916); по умолчанию уволенные скрыты (#1686).
   *  При `deactivatedOnly=true` доступны только владельцу, модератору или
   *  системному админу (`core.admin`, иначе 403). */
  async list(
    actorOrUserId: string | { id: string; permissions: readonly string[] },
    conversationId: string,
    query: Omit<ListConversationMembersQuery, 'deactivatedOnly'> & { deactivatedOnly?: boolean },
  ): Promise<Paginated<ConversationMember>> {
    const viewerPermissions = typeof actorOrUserId === 'string' ? [] : actorOrUserId.permissions;
    const { membership } = await resolveConversationReadAccess(
      {
        conversations: this.repo,
        projectChat: this.projectChat,
        taskChat: this.taskChat,
        letterChat: this.letterChat,
      },
      actorOrUserId,
      conversationId,
    );
    await this.assertAiVisible(conversationId);
    const deactivatedOnly = Boolean(query.deactivatedOnly);
    const canSeeDeactivated =
      membership?.role === 'owner' ||
      membership?.role === 'admin' ||
      viewerPermissions.includes(Permission.CORE_ADMIN);
    if (deactivatedOnly && !canSeeDeactivated) {
      throw DomainException.forbidden(
        'Only chat owners, moderators, or admins can view deactivated members',
      );
    }
    const allDeactivatedIds = this.userProfiles.listDeactivatedIds
      ? await this.userProfiles.listDeactivatedIds()
      : [];
    const cursor = decodeMemberCursor(query.cursor);
    // Выборка страницы участников с автосменой раскладки при пустой выдаче (#1807).
    const fetchMembersPage = async (
      effectiveSearch: string,
      pageOpts: { limit: number; cursor?: ReturnType<typeof decodeMemberCursor> },
    ) => {
      let searchUserIds: string[] | undefined;
      if (effectiveSearch) {
        const found = deactivatedOnly
          ? await (this.userProfiles.searchAllByDisplayName?.(effectiveSearch, MAX_MEMBERS) ??
              this.userProfiles.searchByDisplayName(effectiveSearch, MAX_MEMBERS))
          : await this.userProfiles.searchByDisplayName(effectiveSearch, MAX_MEMBERS);
        searchUserIds = found.map((ref) => ref.id);
      }
      return this.repo.listMembersPage(conversationId, {
        limit: pageOpts.limit,
        cursor: pageOpts.cursor,
        searchUserIds,
        ...(deactivatedOnly
          ? { includeUserIds: allDeactivatedIds }
          : { excludeUserIds: allDeactivatedIds }),
      });
    };

    const { result: rows } = await runPaginatedWithLayoutFallback(
      query.search,
      Boolean(query.cursor),
      (effectiveSearch) => fetchMembersPage(effectiveSearch, { limit: query.limit, cursor }),
      (r) => r.length === 0,
      (originalSearch) =>
        fetchMembersPage(originalSearch, { limit: 1, cursor: undefined }).then((r) => r.length > 0),
    );
    const page = rows.length > query.limit ? rows.slice(0, query.limit) : rows;
    return buildMembersPageResult(rows, query.limit, await this.toMembers(page));
  }

  /**
   * Добавление участников: право addMembers (дефолт — любой участник);
   * только группы/каналы — состав direct/task/letter фиксирован сущностью
   * (#195). Канал, привязанный к проекту, составом ведёт проект (гвард
   * отсекает по projectId, AUD-003); канал БЕЗ проекта («Новости компании»)
   * добавляет по матрице прав «Добавление участников». Неизвестных справочнику
   * и уже состоящих пропускаем молча; превышение лимита 200 — ошибка валидации.
   * Событие member_added (существует) — gateway доставляет и добавленным.
   */
  async add(
    actorOrUserId: string | { id: string; permissions: readonly string[] },
    conversationId: string,
    body: { userIds: string[] },
  ): Promise<ConversationListItem> {
    const userId = typeof actorOrUserId === 'string' ? actorOrUserId : actorOrUserId.id;
    const viewerPermissions =
      typeof actorOrUserId === 'string' ? undefined : actorOrUserId.permissions;
    await requireConversationAction(this.repo, conversationId, userId, 'addMembers', [
      'group',
      'project_channel',
    ]);
    await this.assertAiVisible(conversationId);
    // Только действующие сотрудники (#343): уволенного в беседу не добавить.
    const known = new Set(await this.userProfiles.filterActiveUserIds([...new Set(body.userIds)]));
    const existing = new Set((await this.repo.listMembers([conversationId])).map((m) => m.userId));
    const toAdd = [...new Set(body.userIds)].filter((id) => known.has(id) && !existing.has(id));
    if (toAdd.length > 0) {
      await this.txRunner.run(async (tx) => {
        // Лимит точный по АКТИВНЫМ участникам (#1686): скрытые уволенные не съедают квоту 200.
        // Блокировка строки беседы сериализует одновременные add (TOCTOU, #195).
        await this.writes.lockConversation(conversationId, tx);
        const currentMembers = await this.repo.listMembers([conversationId], tx);
        const activeCount = (
          await this.userProfiles.filterActiveUserIds(
            currentMembers.map((m) => m.userId),
            tx,
          )
        ).length;
        if (activeCount + toAdd.length > MAX_MEMBERS) {
          throw new DomainException(
            ErrorCode.CHAT_MEMBERS_LIMIT_REACHED,
            'Conversation member limit reached',
            {
              max: MAX_MEMBERS,
            },
          );
        }
        const added = await this.memberships.addMembers(conversationId, toAdd, tx);
        if (added.length > 0) {
          await this.eventBus.emit(
            tx,
            CHAT_EVENTS.MEMBER_ADDED,
            { conversationId, userIds: added, role: 'member' },
            { actorId: userId, aggregateType: 'conversation', aggregateId: conversationId },
          );
        }
      });
    }
    return this.getItemOrThrow(conversationId, userId, viewerPermissions);
  }

  /**
   * Смена роли (модератор ⇄ участник): право manageSettings (дефолт —
   * владелец); только группы и каналы — у direct/task/letter ролей нет
   * (#195); роль владельца не меняется никем (владелец один — создатель).
   */
  async updateRole(
    userId: string,
    conversationId: string,
    memberUserId: string,
    body: { role: 'admin' | 'member' },
  ): Promise<ConversationMember> {
    const target = await this.txRunner.run(async (tx) => {
      await this.writes.lockConversation(conversationId, tx);
      await requireConversationAction(
        this.repo,
        conversationId,
        userId,
        'manageSettings',
        ['group', 'project_channel'],
        tx,
      );
      await this.assertAiVisible(conversationId, tx);
      if (memberUserId === userId) throw DomainException.forbidden('Cannot change own role');
      const [actor, current] = await Promise.all([
        this.repo.findMembership(conversationId, userId, tx),
        this.repo.findMembership(conversationId, memberUserId, tx),
      ]);
      if (!actor) throw DomainException.notFound('Conversation not found');
      if (!current) throw DomainException.notFound('Member not found');
      if (current.role === 'owner') throw DomainException.forbidden('Owner role cannot be changed');
      // Запрещаем менять роль уволенного/неактивного участника через прямой API (#1686).
      const activeTarget = await this.userProfiles.filterActiveUserIds([memberUserId], tx);
      if (activeTarget.length === 0) {
        throw new DomainException(
          ErrorCode.CHAT_PEER_DEACTIVATED,
          'Cannot change role of deactivated member',
          undefined,
          409,
        );
      }
      // Строгая иерархия ролей (#1711): актёр обязан быть строго старше текущей и назначаемой роли.
      const rankOf = (r: string) =>
        CONVERSATION_ROLE_RANK[r as keyof typeof CONVERSATION_ROLE_RANK] ?? 0;
      if (rankOf(actor.role) <= rankOf(current.role) || rankOf(actor.role) <= rankOf(body.role)) {
        throw DomainException.forbidden('Actor rank must exceed target and requested role');
      }
      if (current.role !== body.role) {
        const updated = await this.memberships.updateMemberRole(
          conversationId,
          memberUserId,
          body.role,
          tx,
        );
        if (!updated) throw DomainException.notFound('Member not found');
        await this.eventBus.emit(
          tx,
          CHAT_EVENTS.MEMBER_ROLE_CHANGED,
          { conversationId, userId: memberUserId, role: body.role, actorId: userId },
          { actorId: userId, aggregateType: 'conversation', aggregateId: conversationId },
        );
      }
      return current;
    });
    const updated = await this.toMembers([
      { userId: memberUserId, role: body.role, joinedAt: target.joinedAt },
    ]);
    if (!updated[0]) throw DomainException.notFound('Member not found');
    return updated[0];
  }

  /**
   * Исключение участника: право removeMembers (дефолт — владелец и модераторы)
   * + иерархия — актёр строго старше цели (модератора снимает только
   * владелец); только группы/каналы (#195). Канал с проектом составом ведёт
   * проект (гвард отсекает по projectId, AUD-003); канал без проекта исключает
   * по матрице прав. Владельца исключить нельзя. Вместе со строкой участия
   * уходит черновик исключённого (user-FK нет — чистим явно).
   */
  async remove(userId: string, conversationId: string, memberUserId: string): Promise<void> {
    await this.txRunner.run(async (tx) => {
      await this.writes.lockConversation(conversationId, tx);
      await requireConversationAction(
        this.repo,
        conversationId,
        userId,
        'removeMembers',
        ['group', 'project_channel'],
        tx,
      );
      const target = await this.repo.findMembership(conversationId, memberUserId, tx);
      if (!target) throw DomainException.notFound('Member not found');
      if (target.role === 'owner') {
        throw DomainException.forbidden('Owner cannot be removed');
      }
      const actor = await this.repo.findMembership(conversationId, userId, tx);
      if (
        actor &&
        (CONVERSATION_ROLE_RANK[actor.role as keyof typeof CONVERSATION_ROLE_RANK] ?? 0) <=
          (CONVERSATION_ROLE_RANK[target.role as keyof typeof CONVERSATION_ROLE_RANK] ?? 0)
      ) {
        throw DomainException.forbidden('Actor rank must exceed target rank');
      }
      if (!(await this.memberships.removeMember(conversationId, memberUserId, tx))) {
        throw DomainException.notFound('Member not found');
      }
      await this.eventBus.emit(
        tx,
        CHAT_EVENTS.MEMBER_REMOVED,
        { conversationId, userId: memberUserId, actorId: userId },
        { actorId: userId, aggregateType: 'conversation', aggregateId: conversationId },
      );
    });
  }

  /** Самостоятельный выход участника из беседы (#1687). */
  leave(userId: string, conversationId: string): Promise<void> {
    return leaveConversation(
      {
        repo: this.repo,
        writes: this.writes,
        memberships: this.memberships,
        txRunner: this.txRunner,
        eventBus: this.eventBus,
        userProfiles: this.userProfiles,
      },
      userId,
      conversationId,
    );
  }

  private async getItemOrThrow(
    conversationId: string,
    userId: string,
    viewerPermissions?: readonly string[],
  ): Promise<ConversationListItem> {
    const row = await this.repo.findListItem(conversationId, userId);
    if (!row) throw DomainException.notFound('Conversation not found');
    const members = await this.repo.listMembers([conversationId]);
    return this.items.toItem(row, { viewerId: userId, viewerPermissions, members });
  }

  /** Строки участия → DTO участников (профили — read-порт справочника). */
  private toMembers(
    rows: Array<{ userId: string; role: string; joinedAt: Date }>,
  ): Promise<ConversationMember[]> {
    return mapConversationMembers(rows, this.userProfiles);
  }

  /** Проверяет доступность беседы для облачного ИИ-ассистента (fail-closed). */
  private assertAiVisible(
    conversationId: string,
    tx?: Parameters<Parameters<TransactionRunner['run']>[0]>[0],
  ): Promise<void> {
    const ports = {
      letterChat: this.letterChat,
      taskChat: this.taskChat,
      projectReader: this.projectReader,
    };
    return assertConversationVisibleForAi(this.repo, conversationId, ports, tx);
  }
}
