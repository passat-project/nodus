import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Readable } from 'node:stream';
import {
  CHAT_EVENTS,
  type ChatUnreadSummary,
  type ConversationDraft,
  type ConversationListItem,
  type CreateConversationBody,
  type FollowConversationResult,
  type ListConversationsQuery,
  type Paginated,
} from '@nodus/contracts';

import { EventBus } from '../../../core/events/event-bus.js';
import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import {
  AVATAR_PROCESSOR,
  type AvatarProcessor,
} from '../../../core/ports/avatar-processor.port.js';
import { FILE_STORAGE, type FileStorage } from '../../../core/ports/file-storage.port.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { ConversationItemMapper } from './conversation-item.mapper.js';
import { requireConversationAction } from './conversation-guards.js';
import {
  executeCreateGroupConversation,
  executeListConversations,
} from './conversations-list.helper.js';
import { ConversationsRepository } from './conversations.repository.js';
import { ConversationsWriteRepository } from './conversations-write.repository.js';
import { ConversationMembersRepository } from './conversation-members.repository.js';
import { ConversationDraftsRepository } from './conversation-drafts.repository.js';
import { TASK_CHAT_READER, type TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import {
  LETTER_CHAT_READER,
  type LetterChatReader,
} from '../../correspondence/ports/letter-chat-reader.port.js';
import {
  PROJECT_CHAT_READER,
  type ProjectChatReader,
} from '../../projects/ports/project-reader.port.js';
import { LetterChatService } from '../letter-chat/letter-chat.service.js';
import { TaskChatService } from '../task-chat/task-chat.service.js';
import {
  executeFollowToggle,
  executeJoinFromFeed,
  loadReadableConversationRow,
} from './project-feed-access.helper.js';

/**
 * Беседы: список (LATERAL + unread одним запросом), создание групп/каналов,
 * find-or-create direct, персональные настройки списка, черновики,
 * переименование и аватар (#186 — право changeInfo; участники — отдельный
 * сервис conversation-members.service.ts). Нечлен беседы и несуществующая
 * беседа неотличимы (404 — не палить наличие).
 */
@Injectable()
export class ConversationsService {
  constructor(
    private readonly repo: ConversationsRepository,
    private readonly writes: ConversationsWriteRepository,
    private readonly memberships: ConversationMembersRepository,
    private readonly drafts: ConversationDraftsRepository,
    private readonly items: ConversationItemMapper,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Inject(AVATAR_PROCESSOR) private readonly avatars: AvatarProcessor,
    @Inject(USER_PROFILE_READER) private readonly userProfiles: UserProfileReader,
    @Inject(TASK_CHAT_READER) private readonly taskChat: TaskChatReader,
    @Inject(LETTER_CHAT_READER) private readonly letterChat: LetterChatReader,
    @Optional() @Inject(PROJECT_CHAT_READER) private readonly projects?: ProjectChatReader,
    @Optional() private readonly taskChatService?: TaskChatService,
    @Optional() private readonly letterChatService?: LetterChatService,
    // #1238 (F2): отправка заменённого аватара беседы в 30-дневную корзину.
    @Optional() @Inject(FILE_STORAGE) private readonly storage?: FileStorage,
  ) {}

  list(
    userId: string,
    query: Omit<ListConversationsQuery, 'scope' | 'includeClosed'> &
      Partial<Pick<ListConversationsQuery, 'scope' | 'includeClosed'>>,
  ): Promise<Paginated<ConversationListItem>> {
    return executeListConversations(
      {
        repo: this.repo,
        items: this.items,
        userProfiles: this.userProfiles,
        taskChat: this.taskChat,
        letterChat: this.letterChat,
      },
      userId,
      query,
    );
  }

  /** Сводка непрочитанных по вкладкам мессенджера: точная сумма по всем
   *  беседам (см. unreadSummaryForUser — список пагинирован). */
  async unreadSummary(userId: string): Promise<ChatUnreadSummary> {
    return this.repo.unreadSummaryForUser(userId);
  }

  /** Создание группы/канала: создатель owner, участники member (мок: без них). */
  async create(userId: string, body: CreateConversationBody): Promise<ConversationListItem> {
    const conversationId = await executeCreateGroupConversation(
      {
        writes: this.writes,
        txRunner: this.txRunner,
        eventBus: this.eventBus,
        userProfiles: this.userProfiles,
      },
      userId,
      body,
    );
    return this.getItemOrThrow(conversationId, userId);
  }

  /** Find-or-create direct (включая «Избранное» с собой); 404 — нет такого
   *  user. Новая беседа — только с действующим сотрудником (#343): с уволенным
   *  открывается лишь существующая (история переписки), иначе 404. */
  async findOrCreateDirect(
    userId: string,
    peerId: string,
  ): Promise<{ item: ConversationListItem; created: boolean }> {
    if ((await this.userProfiles.findRefs([peerId])).length === 0) {
      throw DomainException.notFound('User not found');
    }
    const peerActive = (await this.userProfiles.filterActiveUserIds([peerId])).length === 1;
    const result = await this.txRunner.run(async (tx) => {
      const created = await this.writes.findOrCreateDirect(userId, peerId, tx, peerActive);
      if (!created) throw DomainException.notFound('User not found');
      if (created.created) {
        await this.eventBus.emit(
          tx,
          CHAT_EVENTS.CONVERSATION_CREATED,
          {
            conversationId: created.id,
            type: 'direct',
            title: null,
            createdBy: userId,
            memberIds: [...new Set([userId, peerId])],
          },
          { actorId: userId, aggregateType: 'conversation', aggregateId: created.id },
        );
      }
      return created;
    });
    return { item: await this.getItemOrThrow(result.id, userId), created: result.created };
  }

  /** Персональные настройки (pinned/muted/snoozed/hidden) — только член. */
  async patch(
    userId: string,
    conversationId: string,
    patch: { pinned?: boolean; muted?: boolean; snoozed?: boolean; hidden?: boolean },
  ): Promise<ConversationListItem> {
    if (!(await this.repo.findMembership(conversationId, userId))) {
      throw DomainException.notFound('Conversation not found');
    }
    await this.memberships.updateMemberSettings(conversationId, userId, patch);
    return this.getItemOrThrow(conversationId, userId);
  }

  /** PUT черновика: пустой текст = удаление; revision растит сервер (LWW). */
  async putDraft(
    userId: string,
    conversationId: string,
    text: string,
  ): Promise<ConversationDraft | null> {
    if (!(await this.repo.findMembership(conversationId, userId))) {
      throw DomainException.notFound('Conversation not found');
    }
    const draft = await this.drafts.putDraft(conversationId, userId, text);
    return draft
      ? { text: draft.text, revision: draft.revision, updatedAt: draft.updatedAt.toISOString() }
      : null;
  }

  /** Переименование (#186): право changeInfo матрицы (группы и каналы). */
  updateInfo(
    userId: string,
    conversationId: string,
    body: { title: string },
  ): Promise<ConversationListItem> {
    return this.mutateInfo(
      userId,
      conversationId,
      (tx) => this.writes.updateTitle(conversationId, body.title, tx),
      { title: body.title },
    );
  }

  /** Установка/смена аватара беседы (#186, #1238 F2): обработка sharp ДО tx, фиксация + outbox в tx. */
  async setAvatar(
    userId: string,
    conversationId: string,
    input: { name: string; size: number },
    content: Readable,
  ): Promise<ConversationListItem> {
    await requireConversationAction(this.repo, conversationId, userId, 'changeInfo', [
      'group',
      'project_channel',
    ]);
    const prevAvatarFileId =
      typeof this.writes.findAvatarFileId === 'function'
        ? await this.writes.findAvatarFileId(conversationId)
        : null;
    const { fileId } = await this.avatars.process(
      { ownerId: userId, name: input.name, size: input.size },
      content,
    );
    const updated = await this.mutateInfo(
      userId,
      conversationId,
      (tx) => this.writes.updateAvatar(conversationId, fileId, tx),
      { avatarChanged: true, avatarAction: 'set' },
      true,
    );
    if (prevAvatarFileId && prevAvatarFileId !== fileId) {
      await this.storage?.trashAvatar?.(prevAvatarFileId, userId).catch(() => undefined);
    }
    return updated;
  }

  /** Убрать аватар беседы (заглушка из инициалов, #186, #1238 F2). */
  async removeAvatar(userId: string, conversationId: string): Promise<ConversationListItem> {
    const prevAvatarFileId =
      typeof this.writes.findAvatarFileId === 'function'
        ? await this.writes.findAvatarFileId(conversationId)
        : null;
    const updated = await this.mutateInfo(
      userId,
      conversationId,
      (tx) => this.writes.updateAvatar(conversationId, null, tx),
      { avatarChanged: true, avatarAction: 'removed' },
    );
    if (prevAvatarFileId) {
      await this.storage?.trashAvatar?.(prevAvatarFileId, userId).catch(() => undefined);
    }
    return updated;
  }

  private async mutateInfo(
    userId: string,
    conversationId: string,
    apply: (tx: Parameters<Parameters<TransactionRunner['run']>[0]>[0]) => Promise<boolean>,
    changes: { title?: string; avatarChanged?: boolean; avatarAction?: 'set' | 'removed' },
    checked = false,
  ): Promise<ConversationListItem> {
    if (!checked) {
      await requireConversationAction(this.repo, conversationId, userId, 'changeInfo', [
        'group',
        'project_channel',
      ]);
    }
    await this.txRunner.run(async (tx) => {
      if (!(await apply(tx))) throw DomainException.notFound('Conversation not found');
      await this.emitUpdated(tx, conversationId, userId, changes);
    });
    return this.getItemOrThrow(conversationId, userId);
  }

  /** Строка списка беседы для участника или читателя («Лента»/решающий, #252, #456). */
  item(
    conversationId: string,
    actorOrUserId: string | { id: string; permissions: readonly string[] },
  ): Promise<ConversationListItem> {
    return this.getItemOrThrow(conversationId, actorOrUserId);
  }

  /** Переключение подписки «Следить» на чат папки `project_node` (`POST /follow`, #456). */
  setFollowing(
    userId: string,
    conversationId: string,
    following: boolean,
  ): Promise<FollowConversationResult> {
    return executeFollowToggle(
      { conversations: this.repo, memberships: this.memberships },
      userId,
      conversationId,
      following,
    );
  }

  /** Присоединение участника проекта к открытой задаче/письму из «Ленты» (`POST /join`, #456). */
  async join(
    actor: { id: string; permissions: readonly string[] },
    conversationId: string,
  ): Promise<ConversationListItem> {
    if (!(await this.repo.findMembership(conversationId, actor.id))) {
      await executeJoinFromFeed(
        {
          conversations: this.repo,
          projects: this.projects,
          taskChat: this.taskChat,
          letterChat: this.letterChat,
          taskChatService: this.taskChatService,
          letterChatService: this.letterChatService,
        },
        actor,
        conversationId,
      );
    }
    return this.getItemOrThrow(conversationId, actor);
  }

  /** Может ли пользователь читать беседу как решающий (#433): только беседа
   *  задачи и только если он держатель её текущего шага. */
  async canReadAsDecider(conversationId: string, userId: string): Promise<boolean> {
    const taskId = await this.repo.findTaskId(conversationId);
    return taskId !== null && (await this.taskChat.isDecider(taskId, userId));
  }

  private async getItemOrThrow(
    conversationId: string,
    actorOrUserId: string | { id: string; permissions: readonly string[] },
  ): Promise<ConversationListItem> {
    const { row, viewerId } = await loadReadableConversationRow(
      {
        conversations: this.repo,
        projects: this.projects,
        taskChat: this.taskChat,
        letterChat: this.letterChat,
      },
      conversationId,
      actorOrUserId,
    );
    const members = await this.repo.listMembers([conversationId]);
    return this.items.toItem(row, { viewerId, members });
  }

  private async emitUpdated(
    tx: Parameters<Parameters<TransactionRunner['run']>[0]>[0],
    conversationId: string,
    actorId: string,
    changes: { title?: string; avatarChanged?: boolean; avatarAction?: 'set' | 'removed' },
  ): Promise<void> {
    await this.eventBus.emit(
      tx,
      CHAT_EVENTS.CONVERSATION_UPDATED,
      { conversationId, ...changes },
      { actorId, aggregateType: 'conversation', aggregateId: conversationId },
    );
  }
}
