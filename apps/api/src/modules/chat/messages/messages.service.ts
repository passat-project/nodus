import { Inject, Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  type ChatMessage,
  type EditMessageBody,
  type ListMessagesQuery,
  type MessageMentionInvite,
  type Paginated,
  type ReadConversationResult,
  type SendMessageBody,
} from '@nodus/contracts';

import { EventBus } from '../../../core/events/event-bus.js';
import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { AiPrivacyContext } from '../../../core/privacy/ai-privacy-context.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { FILE_STORAGE, type FileStorage } from '../../../core/ports/file-storage.port.js';
import {
  FILE_TEXT_PURGER,
  type FileTextPurger,
} from '../../../core/ports/file-text-purger.port.js';
import { StorageUsageRegistry } from '../../../core/ports/storage-usage.registry.js';
import {
  ConversationsRepository,
  type MemberRow,
} from '../conversations/conversations.repository.js';
import { ConversationMembersRepository } from '../conversations/conversation-members.repository.js';
import { ConversationDraftsRepository } from '../conversations/conversation-drafts.repository.js';
import {
  LETTER_CHAT_READER,
  type LetterChatReader,
} from '../../correspondence/ports/letter-chat-reader.port.js';
import {
  PROJECT_CHAT_READER,
  type ProjectChatReader,
} from '../../projects/ports/project-reader.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { TASK_CHAT_READER, type TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import { MessageDtoMapper } from './message-dto.mapper.js';
import {
  everMentionedFromMatches,
  resolveEntityMentionInvite,
  resolveMentionTargets,
} from './mentions.js';
import type { MessageRow } from './message-row.js';
import { MessagesRepository } from './messages.repository.js';
import { MessagesWriteRepository } from './messages-write.repository.js';
import { MessagesLifecycleRepository } from './messages-lifecycle.repository.js';
import { MessagesReadStateRepository } from './messages-read-state.repository.js';
import {
  CALENDAR_PRIVACY_READER,
  type CalendarPrivacyReader,
} from '../../calendar/ports/calendar-privacy-reader.port.js';
import { resolveSendPrivacyState } from './conversation-popup-mask.helper.js';
import {
  executeSendInTx,
  type SendInTxParams,
  type SendInTxResult,
} from './messages-send-tx.helper.js';
import {
  executeListMessages,
  executeLookupMessages,
  executeReadConversation,
} from './messages-read-conversation.helper.js';
import { executeEditMessage } from './messages-edit.helper.js';
import { assertProjectConversationAccess } from './project-conversation-access.helper.js';
import { canViewTaskConversation, type TaskChatActor } from './task-conversation-access.helper.js';
import { AttachmentsRepository } from './attachments.repository.js';
import { ThumbnailQueue } from './thumbnail.queue.js';
import { ThreadParticipantsRepository } from './thread-participants.repository.js';
import { ThreadReadsRepository } from './thread-reads.repository.js';
import { BacklinksWriteRepository } from '../backlinks/backlinks-write.repository.js';
import { VaultWriteRepository } from '../vault/vault-write.repository.js';
import { StickersRepository } from '../stickers/stickers.repository.js';
import { PollsRepository } from '../polls/polls.repository.js';
import { VoiceTranscribeService } from '../voice/voice-transcribe.service.js';

export interface SendResult {
  message: MessageRow;
  members: MemberRow[];
  replayed: boolean;
  /** Подсказка приглашения не-участников после @упоминания в чате задачи/письма (#440). */
  mentionInvite?: MessageMentionInvite;
}

// >300 строк — обоснование (I5): транзакция отправки (идемпотентность+seq+вложения+побочные+события)
// неразрывна; правка/удаление разделяют те же инварианты правила следа — единый сервис агрегата.
// Подготовка/эффекты отправки — messages-send-prepare.ts, удаление — messages-delete.service.ts.
/**
 * Ядро сообщений: отправка (seq + идемпотентность в БД + outbox в одной
 * транзакции), лента/треды курсором по seq, квитанции просмотров (POST
 * /read — watermark GREATEST), правка/удаление по правилу следа. Все
 * мутации сообщений начинаются с UPDATE conversations SET last_seq →
 * транзакции беседы сериализуются.
 */
@Injectable()
export class MessagesService {
  constructor(
    private readonly repo: MessagesRepository,
    private readonly writes: MessagesWriteRepository,
    private readonly lifecycle: MessagesLifecycleRepository,
    private readonly readState: MessagesReadStateRepository,
    private readonly attachmentsRepo: AttachmentsRepository,
    private readonly conversations: ConversationsRepository,
    private readonly memberships: ConversationMembersRepository,
    private readonly drafts: ConversationDraftsRepository,
    private readonly mapper: MessageDtoMapper,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Inject(USER_PROFILE_READER) private readonly userProfiles: UserProfileReader,
    private readonly threadParticipants: ThreadParticipantsRepository,
    private readonly threadReads: ThreadReadsRepository,
    private readonly stickersRepo: StickersRepository,
    private readonly vault: VaultWriteRepository,
    private readonly thumbnailQueue: ThumbnailQueue,
    @Inject(PROJECT_CHAT_READER) private readonly projectChat: ProjectChatReader,
    // #433, #1250 (ADR-0050): необязательны для юнит-тестов сообщений; в приложении ChatModule
    // импортирует TasksPortsModule и CorrespondencePortsModule (также запрет OCR конфиденциальных бесед).
    @Optional() @Inject(TASK_CHAT_READER) private readonly taskChat?: TaskChatReader,
    @Optional() @Inject(LETTER_CHAT_READER) private readonly letterChat?: LetterChatReader,
    // #1121: опросы — необязательны для старых юнит-тестов отправки; в
    // приложении ChatModule всегда предоставляет репозиторий.
    @Optional() private readonly polls?: PollsRepository,
    // #1241: авто-транскрибация голосовых при отправке (опционально для старых юнит-тестов).
    @Optional() private readonly voiceTranscribe?: VoiceTranscribeService,
    // #1264 (ADR-0050): очистка OCR-текста при отвязке вложения при правке сообщения.
    @Optional() @Inject(FILE_TEXT_PURGER) private readonly fileTextPurger?: FileTextPurger,
    // #1395: синхронное обновление обратных ссылок `message_entity_mentions` в транзакциях отправки/правки.
    @Optional() private readonly backlinks?: BacklinksWriteRepository,
    // #1238 (F1): отправка отвязанных вложений в 30-дневную корзину.
    @Optional() @Inject(FILE_STORAGE) private readonly storage?: FileStorage,
    @Optional() private readonly usageRegistry?: StorageUsageRegistry,
    // #1709 (ADR-0050): проверка секретности проекта беседы при отправке/правке вложений.
    @Optional() @Inject(PROJECT_READER) private readonly projectReader?: ProjectReader,
    // W15-12 (ADR-0064): проверка приватных встреч календаря для маскирования десктоп-попапов.
    @Optional()
    @Inject(CALENDAR_PRIVACY_READER)
    private readonly calendarPrivacy?: CalendarPrivacyReader,
  ) {}

  // ===== Чтение =====

  /** Страница ленты/треда (ASC в странице, курсор назад по seq). */
  list(
    actorOrUserId: string | TaskChatActor,
    conversationId: string,
    query: ListMessagesQuery,
  ): Promise<Paginated<ChatMessage>> {
    return executeListMessages(this.deps(), actorOrUserId, conversationId, query);
  }

  /** Квитанция просмотров (#102 раунд 2, #971, #1127, #1516, #1714). */
  readConversation(
    actorOrUserId: string | TaskChatActor,
    conversationId: string,
    upToSeq: number,
    threadRootId?: string,
  ): Promise<ReadConversationResult> {
    return executeReadConversation(
      this.deps(),
      actorOrUserId,
      conversationId,
      upToSeq,
      threadRootId,
    );
  }

  // ===== Поиск по id (окно перехода, #380) =====

  /** Живые сообщения беседы по id (окно перехода, #380): участник, решающий задачи или читатель «Ленты» проекта (#1916). */
  lookup(
    actorOrUserId: string | TaskChatActor,
    conversationId: string,
    messageIds: readonly string[],
  ): Promise<{ messages: MessageRow[]; members: MemberRow[] }> {
    return executeLookupMessages(this.deps(), actorOrUserId, conversationId, messageIds);
  }

  // ===== Отправка =====

  /**
   * Отправка: транзакция [replay-проверка → валидации → seq → INSERT ON
   * CONFLICT → вложения → гашение черновика/снуза → события]. Идемпотентность
   * двойная: Redis-интерсептор (ADR-0005) на повторе запроса и уникальная
   * пара (author, client_message_id) в БД на crash-окно между реплеем и
   * фиксацией. client_message_id = Idempotency-Key запроса.
   */
  async send(
    actor: TaskChatActor,
    conversationId: string,
    body: SendMessageBody,
    idempotencyKey: string | undefined,
  ): Promise<SendResult> {
    const userId = actor.id;
    const taskCanView = await canViewTaskConversation(
      this.conversations,
      this.taskChat,
      conversationId,
      actor,
    );
    if (!taskCanView) throw DomainException.notFound('Conversation not found');
    await assertProjectConversationAccess(
      this.conversations,
      this.projectChat,
      conversationId,
      actor,
    );
    const clientMessageId = idempotencyKey ?? randomUUID();
    const mentionMatches = body.poll
      ? []
      : await resolveMentionTargets(
          this.userProfiles,
          this.conversations,
          conversationId,
          body.text,
          userId,
        );
    const everMentioned = body.poll
      ? []
      : everMentionedFromMatches(body.text, userId, mentionMatches);
    // Безусловная проверка конфиденциальности (ADR-0050 OCR, #456 PROJECT_ACTIVITY, W15-12 попапы).
    const { confidential, broadcastProjectActivity, masked } = await resolveSendPrivacyState({
      conversations: this.conversations,
      letterChat: this.letterChat,
      taskChat: this.taskChat,
      projectReader: this.projectReader,
      calendarPrivacy: this.calendarPrivacy,
      conversationId,
    });
    if (AiPrivacyContext.shouldExcludeConfidential() && confidential) {
      throw DomainException.notFound('Conversation not found');
    }
    const skipOcr = body.poll || (body.attachmentIds?.length ?? 0) === 0 ? false : confidential;
    const txResult = await this.txRunner.run((tx) =>
      this.sendInTx(tx, {
        actor,
        conversationId,
        body,
        clientMessageId,
        mentionMatches,
        everMentioned,
        confidential,
        masked,
        skipOcr,
        broadcastProjectActivity,
        taskCanView,
      }),
    );
    return this.runPostSendEffects(actor, conversationId, body, txResult);
  }

  /** Транзакционное ядро отправки (используется и `send`, и ленивым 1-м сообщением `project_node`, #456). */
  sendInTx(tx: TransactionClient, params: SendInTxParams): Promise<SendInTxResult> {
    return executeSendInTx(this.deps(), tx, params);
  }

  /** Пост-коммит эффекты отправки (подсказка @упоминания не-участников задачи/письма, #440). */
  async runPostSendEffects(
    actor: { id: string; permissions: readonly string[] },
    conversationId: string,
    body: SendMessageBody,
    txResult: SendResult & { entityRef: { type: 'task' | 'letter'; id: string } | null },
  ): Promise<SendResult> {
    const { entityRef, ...base } = txResult;
    if (base.replayed || !entityRef || body.poll) return base;
    const mentionInvite = await resolveEntityMentionInvite(
      this.deps(),
      actor,
      conversationId,
      entityRef,
      body.text,
    );
    return mentionInvite ? { ...base, mentionInvite } : base;
  }

  // ===== Правка =====

  /** Правка (#188, #1714): текст + опционально полный состав вложений. Только автор, без давности. */
  edit(
    actorOrUserId: string | TaskChatActor,
    conversationId: string,
    messageId: string,
    body: EditMessageBody,
  ): Promise<{ message: MessageRow; members: MemberRow[] }> {
    return executeEditMessage(this.deps(), actorOrUserId, conversationId, messageId, body);
  }

  /** Единая сборка зависимостей для вынесенных транзакционных хелперов сервиса сообщений. */
  private deps() {
    return {
      repo: this.repo,
      writes: this.writes,
      lifecycle: this.lifecycle,
      readState: this.readState,
      attachmentsRepo: this.attachmentsRepo,
      conversations: this.conversations,
      memberships: this.memberships,
      drafts: this.drafts,
      mapper: this.mapper,
      txRunner: this.txRunner,
      eventBus: this.eventBus,
      userProfiles: this.userProfiles,
      threadParticipants: this.threadParticipants,
      threadReads: this.threadReads,
      stickersRepo: this.stickersRepo,
      vault: this.vault,
      thumbnailQueue: this.thumbnailQueue,
      projectChat: this.projectChat,
      taskChat: this.taskChat,
      letterChat: this.letterChat,
      polls: this.polls,
      voiceTranscribe: this.voiceTranscribe,
      fileTextPurger: this.fileTextPurger,
      backlinks: this.backlinks,
      storage: this.storage,
      usageRegistry: this.usageRegistry,
      projectReader: this.projectReader,
    };
  }
}
