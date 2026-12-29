import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Readable } from 'node:stream';
import type {
  ChatUnreadSummary,
  ConversationDraft,
  ConversationListItem,
  CreateConversationBody,
  FollowConversationResult,
  ListConversationsQuery,
  Paginated,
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
import {
  executeRemoveConversationAvatar,
  executeSetConversationAvatar,
} from './conversation-avatar.helper.js';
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
  PROJECT_READER,
  type ProjectChatReader,
  type ProjectReader,
} from '../../projects/ports/project-reader.port.js';
import { assertConversationVisibleForAi } from './conversation-ai-privacy.js';
import {
  emitConversationUpdated,
  emitConversationUserState,
  executeFindOrCreateDirect,
} from './conversation-direct.helper.js';
import { LetterChatService } from '../letter-chat/letter-chat.service.js';
import { canViewTaskConversation } from '../messages/task-conversation-access.helper.js';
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
    @Optional() @Inject(PROJECT_READER) private readonly projectReader?: ProjectReader,
  ) {}

  list(
    actorOrUserId: string | { id: string; permissions: readonly string[] },
    query: Omit<ListConversationsQuery, 'scope' | 'includeClosed' | 'unreadOnly'> &
      Partial<Pick<ListConversationsQuery, 'scope' | 'includeClosed' | 'unreadOnly'>>,
  ): Promise<Paginated<ConversationListItem>> {
    return executeListConversations(
      {
        repo: this.repo,
        items: this.items,
        userProfiles: this.userProfiles,
        taskChat: this.taskChat,
        letterChat: this.letterChat,
        projectReader: this.projectReader,
      },
      actorOrUserId,
      query,
    );
  }

  /** Сводка непрочитанных по вкладкам мессенджера: точная сумма по всем видимым беседам (#1686). */
  async unreadSummary(userId: string): Promise<ChatUnreadSummary> {
    const deactivatedUserIds = this.userProfiles.listDeactivatedIds
      ? await this.userProfiles.listDeactivatedIds()
      : [];
    return this.repo.unreadSummaryForUser(userId, deactivatedUserIds);
  }

  /** Создание группы/канала: создатель owner, участники member (мок: без них). */
  async create(userId: string, body: CreateConversationBody): Promise<ConversationListItem> {
    const id = await executeCreateGroupConversation(
      {
        writes: this.writes,
        txRunner: this.txRunner,
        eventBus: this.eventBus,
        userProfiles: this.userProfiles,
      },
      userId,
      body,
    );
    return this.getItemOrThrow(id, userId);
  }

  /** Find-or-create direct (включая «Избранное» с собой); 404 — нет такого user (#343). */
  async findOrCreateDirect(
    userId: string,
    peerId: string,
  ): Promise<{ item: ConversationListItem; created: boolean }> {
    const result = await executeFindOrCreateDirect(
      {
        writes: this.writes,
        txRunner: this.txRunner,
        eventBus: this.eventBus,
        userProfiles: this.userProfiles,
      },
      userId,
      peerId,
    );
    return { item: await this.getItemOrThrow(result.id, userId), created: result.created };
  }

  /** Персональные настройки (pinned/muted/mutedUntil/muteMode/snoozed/hidden) — только член; эмитит WS для других вкладок (#1511, #2021). */
  async patch(
    actorOrUserId: string | { id: string; permissions: readonly string[] },
    conversationId: string,
    patch: {
      pinned?: boolean;
      muted?: boolean;
      mutedUntil?: string | null;
      muteMode?: 'all' | 'sound_only';
      snoozed?: boolean;
      hidden?: boolean;
    },
  ): Promise<ConversationListItem> {
    const actor =
      typeof actorOrUserId === 'string'
        ? { id: actorOrUserId, permissions: [] as readonly string[] }
        : actorOrUserId;
    const userId = actor.id;
    if (!(await this.repo.findMembership(conversationId, userId))) {
      throw DomainException.notFound('Conversation not found');
    }
    // Defense-in-depth (#1714, #2021): проверяем видимость в ИИ-контексте и доступ к задаче ДО мутации.
    await this.assertAiVisible(conversationId);
    if (typeof this.repo.findTypeAndPermissions === 'function') {
      const conv = await this.repo.findTypeAndPermissions(conversationId);
      if (
        conv?.type === 'task' &&
        !(await canViewTaskConversation(
          conv.taskId ? { findTaskId: async () => conv.taskId } : this.repo,
          this.taskChat,
          conversationId,
          actor,
        ))
      ) {
        throw DomainException.notFound('Conversation not found');
      }
    }
    await this.txRunner.run(async (tx) => {
      await this.memberships.updateMemberSettings(conversationId, userId, patch, tx);
      await this.emitUserState(tx, userId, conversationId);
    });
    return this.getItemOrThrow(conversationId, actorOrUserId);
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
    await this.assertAiVisible(conversationId);
    const draft = await this.drafts.putDraft(conversationId, userId, text);
    return draft
      ? { text: draft.text, revision: draft.revision, updatedAt: draft.updatedAt.toISOString() }
      : null;
  }

  /** Переименование (#186): право changeInfo матрицы (группы и каналы). */
  updateInfo(userId: string, conversationId: string, body: { title: string }) {
    const apply = (tx: Parameters<Parameters<TransactionRunner['run']>[0]>[0]) =>
      this.writes.updateTitle(conversationId, body.title, tx);
    return this.mutateInfo(userId, conversationId, apply, { title: body.title });
  }

  /** Установка/смена аватара беседы (#186, #1238 F2): обработка sharp ДО tx, фиксация + outbox в tx. */
  setAvatar(
    userId: string,
    conversationId: string,
    input: { name: string; size: number },
    content: Readable,
  ) {
    return executeSetConversationAvatar(this.avatarDeps(), userId, conversationId, input, content);
  }

  /** Убрать аватар беседы (заглушка из инициалов, #186, #1238 F2). */
  removeAvatar(userId: string, conversationId: string) {
    return executeRemoveConversationAvatar(this.avatarDeps(), userId, conversationId);
  }

  private avatarDeps() {
    return {
      repo: this.repo,
      writes: this.writes,
      avatars: this.avatars,
      storage: this.storage,
      mutateInfo: this.mutateInfo.bind(this),
    };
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

  /** Переключение подписки «Следить» на чат папки `project_node` (`POST /follow`, #456, #1511).
   *  Запись `following` и outbox-событие `chat.user_state_changed` выполняются в одной транзакции (I9). */
  setFollowing(
    userId: string,
    conversationId: string,
    following: boolean,
  ): Promise<FollowConversationResult> {
    return this.txRunner.run(async (tx) => {
      const result = await executeFollowToggle(
        { conversations: this.repo, memberships: this.memberships },
        userId,
        conversationId,
        following,
        tx,
      );
      await this.emitUserState(tx, userId, conversationId);
      return result;
    });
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

  /** Может ли пользователь читать беседу как решающий (#433). */
  async canReadAsDecider(conversationId: string, userId: string): Promise<boolean> {
    const taskId = await this.repo.findTaskId(conversationId);
    return taskId !== null && (await this.taskChat.isDecider(taskId, userId));
  }

  /** Проверяет доступность беседы для облачного ИИ-ассистента (fail-closed). */
  private assertAiVisible(conversationId: string): Promise<void> {
    return assertConversationVisibleForAi(this.repo, conversationId, {
      letterChat: this.letterChat,
      taskChat: this.taskChat,
      projectReader: this.projectReader,
    });
  }

  private async getItemOrThrow(
    conversationId: string,
    actorOrUserId: string | { id: string; permissions: readonly string[] },
  ): Promise<ConversationListItem> {
    await this.assertAiVisible(conversationId);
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
    const viewerPermissions =
      typeof actorOrUserId === 'string' ? undefined : actorOrUserId.permissions;
    return this.items.toItem(row, { viewerId, viewerPermissions, members });
  }

  private emitUserState(
    tx: Parameters<Parameters<TransactionRunner['run']>[0]>[0],
    userId: string,
    conversationId: string,
  ) {
    return emitConversationUserState(this.eventBus, tx, userId, conversationId);
  }

  private emitUpdated(
    tx: Parameters<Parameters<TransactionRunner['run']>[0]>[0],
    conversationId: string,
    actorId: string,
    changes: { title?: string; avatarChanged?: boolean; avatarAction?: 'set' | 'removed' },
  ) {
    return emitConversationUpdated(this.eventBus, tx, conversationId, actorId, changes);
  }
}
