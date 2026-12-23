import { Inject, Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  CHAT_EVENTS,
  MENTION_ALL_ID,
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
import { decodeCursor, encodeCursor } from '../../../core/pagination/cursor.util.js';
import { assertConversationVisibleForAi } from '../conversations/conversation-ai-privacy.js';
import {
  ConversationsRepository,
  type MemberRow,
} from '../conversations/conversations.repository.js';
import { ConversationMembersRepository } from '../conversations/conversation-members.repository.js';
import { ConversationDraftsRepository } from '../conversations/conversation-drafts.repository.js';
import { checkProjectFeedAccess } from '../conversations/project-feed-access.helper.js';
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
import { MessageDtoMapper, readEverMentionedUserIds } from './message-dto.mapper.js';
import { readMentionedUserIds } from './message-mentioned.js';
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
import { applyMessageEditMutation } from './messages-send-guards.js';
import {
  CALENDAR_PRIVACY_READER,
  type CalendarPrivacyReader,
} from '../../calendar/ports/calendar-privacy-reader.port.js';
import { isConfidentialConversation } from './messages-send-prepare.js';
import { resolveSendPrivacyState } from './conversation-popup-mask.helper.js';
import {
  executeSendInTx,
  type SendInTxParams,
  type SendInTxResult,
} from './messages-send-tx.helper.js';
import { AttachmentsRepository } from './attachments.repository.js';
import { ThumbnailQueue } from './thumbnail.queue.js';
import { warmMissingPreviews } from './preview-warmup.js';
import { ThreadParticipantsRepository } from './thread-participants.repository.js';
import { ThreadReadsRepository } from './thread-reads.repository.js';
import { BacklinksWriteRepository } from '../backlinks/backlinks-write.repository.js';
import { VaultWriteRepository } from '../vault/vault-write.repository.js';
import {
  assertMessageEditable,
  purgeOrphanAttachmentsAfterEdit,
  syncEditAttachments,
} from './messages-edit-attachments.js';
import { StickersRepository } from '../stickers/stickers.repository.js';
import { PollsRepository } from '../polls/polls.repository.js';
import { VoiceTranscribeService } from '../voice/voice-transcribe.service.js';

const messageCursorSchema = z.object({ s: z.number().int().positive() });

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

  /** Страница ленты/треда (ASC в странице, курсор назад по seq). Курсор
   *  прочтения НЕ двигает (#102 раунд 2): просмотр = видимость в вьюпорте,
   *  квитанции — POST /read от клиента. */
  async list(
    actorOrUserId: string | { id: string; permissions: readonly string[] },
    conversationId: string,
    query: ListMessagesQuery,
  ): Promise<Paginated<ChatMessage>> {
    const actor =
      typeof actorOrUserId === 'string'
        ? { id: actorOrUserId, permissions: [] as readonly string[] }
        : actorOrUserId;
    const userId = actor.id;
    const membership = await this.conversations.findMembership(conversationId, userId);
    if (!membership) {
      // Читатель-решающий (#433) или участник проекта из общей «Ленты» (#456).
      const taskId = await this.conversations.findTaskId(conversationId);
      const decider =
        taskId !== null &&
        Boolean(this.taskChat && (await this.taskChat.isDecider(taskId, userId)));
      if (!decider) {
        const feedAccess = await checkProjectFeedAccess(
          {
            conversations: this.conversations,
            projects: this.projectChat,
            taskChat: this.taskChat,
            letterChat: this.letterChat,
          },
          conversationId,
          actor,
        );
        if (!feedAccess.allowed) throw DomainException.notFound('Conversation not found');
      }
    }
    if (AiPrivacyContext.shouldExcludeConfidential()) {
      const confidential = await isConfidentialConversation(
        this.conversations,
        this.letterChat,
        this.taskChat,
        conversationId,
        undefined,
        this.projectReader,
      );
      if (confidential) throw DomainException.notFound('Conversation not found');
    }
    const beforeSeq = query.cursor
      ? BigInt(decodeCursor(query.cursor, messageCursorSchema).s)
      : null;
    const { rows, hasMore } = await this.repo.listPage(conversationId, {
      limit: query.limit,
      beforeSeq,
      threadRootId: query.threadRootId ?? null,
    });
    const [members, convMeta] = await Promise.all([
      this.conversations.listMembers([conversationId]),
      typeof this.conversations.findTypeAndPermissions === 'function'
        ? this.conversations.findTypeAndPermissions(conversationId)
        : Promise.resolve(null),
    ]);
    const items = await this.mapper.toDtos(rows, {
      viewerId: userId,
      members,
      ...(convMeta?.type ? { conversationType: convMeta.type } : {}),
    });
    warmMissingPreviews(items, this.thumbnailQueue);
    // Курсор — по самому старому ОТВЕТУ страницы: на первой странице треда
    // корень вставлен первым, а его seq меньше всех ответов — курсор по нему
    // дал бы пустую вторую страницу при hasMore=true.
    const oldest = query.threadRootId ? rows.find((row) => row.id !== query.threadRootId) : rows[0];
    return {
      items,
      nextCursor: hasMore && oldest ? encodeCursor({ s: Number(oldest.seq) }) : null,
    };
  }

  /**
   * Квитанция просмотров (#102 раунд 2): клиент видел до upToSeq (клампится к
   * last_seq беседы — фантомное «всё прочитано» с кривым клиентом невозможно).
   * Watermark двигается GREATEST-ом в своей транзакции; событие — только при
   * реальном изменении (дубликаты/повторы тихи). readAt — фактическое время
   * из строки, не момент эмита.
   *
   * threadRootId (раунд 3) — квитанция ИЗ ТРЕДА: сверх watermark беседы
   * («увидел где угодно = просмотрено») двигает watermark трэда НАБЛЮДАТЕЛЯ
   * (точка «есть новые» на посте гаснет); не-наблюдателю писать нечего.
   * Квитанции «Просмотрено» при этом идут по своей области (#971): лента — по
   * курсору ленты, ответы треда — по watermark треда; чтение треда НЕ делает
   * сотрудника просмотревшим ленту канала.
   *
   * Ответ (#1127) — точный остаток непрочитанного после квитанции (предикат
   * списка бесед, та же транзакция) и последний seq беседы: клиент применяет
   * число сервера — «видел часть» не значит «прочитал всё».
   */
  async readConversation(
    userId: string,
    conversationId: string,
    upToSeq: number,
    threadRootId?: string,
  ): Promise<ReadConversationResult> {
    return this.txRunner.run(async (tx) => {
      // Блокируем строку членства (`FOR UPDATE`), чтобы сериализовать квитанции
      // с исключением участника (`removeMember`/`removeMembers`) и параллельными
      // `POST /read` одного пользователя — без TOCTOU-сирот в `thread_reads` (#1516).
      const isMember =
        typeof this.readState.lockMembership === 'function'
          ? await this.readState.lockMembership(conversationId, userId, tx)
          : Boolean(await this.conversations.findMembership(conversationId, userId, tx));
      if (!isMember) throw DomainException.notFound('Conversation not found');
      const lastSeq = await this.conversations.findLastSeq(conversationId, tx);
      if (lastSeq === null) throw DomainException.notFound('Conversation not found');
      let maxScopeSeq = lastSeq;
      if (threadRootId !== undefined) {
        const root = await this.repo.findByIdInConversation(conversationId, threadRootId, tx);
        if (!root || root.threadRootId !== null) {
          throw DomainException.notFound('Thread root not found');
        }
        // Клампим квитанцию треда к фактическому MAX(seq) его ответов (#1516),
        // чтобы в thread_reads не попадал seq из ленты или чужого треда.
        if (typeof this.repo.findMaxThreadSeq === 'function') {
          const maxThreadSeq = await this.repo.findMaxThreadSeq(conversationId, threadRootId, tx);
          if (maxThreadSeq < maxScopeSeq) maxScopeSeq = maxThreadSeq;
        }
      }
      const requested = BigInt(upToSeq);
      const target = requested <= 0n ? 0n : maxScopeSeq < requested ? maxScopeSeq : requested;
      // В пустой беседе или пустом треде без ответов (target === 0) не двигаем
      // курсоры и не эмитим пустое событие `chat.message_read` (#1516).
      if (target === 0n) {
        const unread = await this.conversations.unreadBucketsFor(conversationId, userId, tx);
        const unreadCount = unread.urgent + unread.important + unread.normal + unread.quiet;
        return { upToSeq: 0, lastSeq: Number(lastSeq), unreadCount, unread, readAt: null };
      }
      const { advanced, lastReadAt } = await this.readState.advanceReadCursor(
        conversationId,
        userId,
        target,
        tx,
        // #971: квитанция треда двигает курсор беседы (бейдж непрочитанного),
        // но не курсор ленты — «Просмотрено» ленты не пересекает границу треда.
        {
          feed: threadRootId === undefined,
          ...(threadRootId !== undefined ? { threadRootId } : {}),
        },
      );
      let threadAdvanced = false;
      let threadParticipantAdvanced = false;
      let threadLastReadAt: Date | null = null;
      if (threadRootId !== undefined) {
        // Учитываем движение watermark наблюдателя треда: если отстал только он,
        // событие `chat.message_read` всё равно должно уйти и погасить бейдж/уведомления (#1677).
        threadParticipantAdvanced = await this.threadParticipants.advanceReadCursor(
          threadRootId,
          userId,
          target,
          tx,
        );
        // Квитанция «Просмотрено» ответов треда (#971, #1516): пишется любому
        // участнику беседы, участие в треде (уведомления) не меняется.
        const threadResult = await this.threadReads.advance(threadRootId, userId, target, tx);
        threadAdvanced = threadResult.advanced;
        threadLastReadAt = threadResult.lastReadAt;
      }
      // Остаток непрочитанного — тем же предикатом, что список бесед, в этой же
      // транзакции: клиент применяет число сервера, а не угадывает (#1127).
      // #771: число входит в событие — другое устройство того же сотрудника
      // гасит бейдж точно, без ожидания опроса.
      const unread = await this.conversations.unreadBucketsFor(conversationId, userId, tx);
      const unreadCount = unread.urgent + unread.important + unread.normal + unread.quiet;
      let effectiveReadAt: Date | null = null;
      if (advanced || threadAdvanced || threadParticipantAdvanced) {
        effectiveReadAt =
          threadRootId !== undefined
            ? (threadLastReadAt ?? lastReadAt ?? new Date())
            : (lastReadAt ?? new Date());
        await this.eventBus.emit(
          tx,
          CHAT_EVENTS.MESSAGE_READ,
          {
            conversationId,
            userId,
            upToSeq: Number(target),
            // #1026: область квитанции — без неё клиент ставил галку не той
            // ленте (тред/пост канала).
            threadRootId: threadRootId ?? null,
            readAt: effectiveReadAt.toISOString(),
            // #771, #456: точный остаток и бакеты для синхронизации других устройств.
            unreadCount,
            unread,
            lastSeq: Number(lastSeq),
          },
          { actorId: userId, aggregateType: 'conversation', aggregateId: conversationId },
        );
      }
      return {
        upToSeq: Number(target),
        lastSeq: Number(lastSeq),
        unreadCount,
        unread,
        readAt: effectiveReadAt?.toISOString() ?? null,
      };
    });
  }

  // ===== Поиск по id (окно перехода, #380) =====

  /** Живые сообщения беседы по id: только участник (иначе 404 — без оракула);
   *  отсутствующие/удалённые молча выпадают. Нужно окну перехода, чтобы
   *  показать файлы/сообщения итога вне загруженной ленты. */
  async lookup(
    userId: string,
    conversationId: string,
    messageIds: readonly string[],
  ): Promise<{ messages: MessageRow[]; members: MemberRow[] }> {
    return this.txRunner.run(async (tx) => {
      const membership = await this.conversations.findMembership(conversationId, userId, tx);
      if (!membership) throw DomainException.notFound('Conversation not found');
      return {
        messages: await this.repo.findLiveByIdsInConversation(conversationId, messageIds, tx),
        members: await this.conversations.listMembers([conversationId], tx),
      };
    });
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
    actor: { id: string; permissions: readonly string[] },
    conversationId: string,
    body: SendMessageBody,
    idempotencyKey: string | undefined,
  ): Promise<SendResult> {
    const userId = actor.id;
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
      }),
    );
    return this.runPostSendEffects(actor, conversationId, body, txResult);
  }

  /** Транзакционное ядро отправки (используется и `send`, и ленивым 1-м сообщением `project_node`, #456). */
  sendInTx(tx: TransactionClient, params: SendInTxParams): Promise<SendInTxResult> {
    return executeSendInTx(
      {
        repo: this.repo,
        writes: this.writes,
        conversations: this.conversations,
        memberships: this.memberships,
        drafts: this.drafts,
        mapper: this.mapper,
        eventBus: this.eventBus,
        threadParticipants: this.threadParticipants,
        stickersRepo: this.stickersRepo,
        vault: this.vault,
        backlinks: this.backlinks,
        projectChat: this.projectChat,
        polls: this.polls,
        voiceTranscribe: this.voiceTranscribe,
        userProfiles: this.userProfiles,
      },
      tx,
      params,
    );
  }

  /** Пост-коммит эффекты отправки (подсказка @упоминания не-участников задачи/письма, #440). */
  async runPostSendEffects(
    actor: { id: string; permissions: readonly string[] },
    conversationId: string,
    body: SendMessageBody,
    txResult: SendResult & { entityRef: { type: 'task' | 'letter'; id: string } | null },
  ): Promise<SendResult> {
    const { entityRef, ...base } = txResult;
    if (!base.replayed && entityRef && !body.poll) {
      const mentionInvite = await resolveEntityMentionInvite(
        {
          userProfiles: this.userProfiles,
          conversations: this.conversations,
          taskChat: this.taskChat,
          letterChat: this.letterChat,
        },
        actor,
        conversationId,
        entityRef,
        body.text,
      );
      if (mentionInvite) return { ...base, mentionInvite };
    }
    return base;
  }

  // ===== Правка =====

  /** Правка (#188): текст + опционально полный состав вложений. Только автор, без давности. */
  async edit(
    userId: string,
    conversationId: string,
    messageId: string,
    body: EditMessageBody,
  ): Promise<{ message: MessageRow; members: MemberRow[] }> {
    await assertConversationVisibleForAi(this.conversations, conversationId, {
      letterChat: this.letterChat,
      taskChat: this.taskChat,
      projectReader: this.projectReader,
    });
    const mentionMatches = await resolveMentionTargets(
      this.userProfiles,
      this.conversations,
      conversationId,
      body.text,
      userId,
    );
    const skipOcr =
      body.attachmentIds === undefined
        ? false
        : await isConfidentialConversation(
            this.conversations,
            this.letterChat,
            this.taskChat,
            conversationId,
            undefined,
            this.projectReader,
          );
    let removedFileIds: string[] = [];
    const result = await this.txRunner.run(async (tx) => {
      if (!(await this.conversations.findMembership(conversationId, userId, tx)))
        throw DomainException.notFound('Conversation not found');
      const message = assertMessageEditable(
        await this.repo.findByIdInConversation(conversationId, messageId, tx),
        userId,
      );
      // Состав вложений правки — messages-edit-attachments.ts (#188, I5).
      const attachmentsChanged = await syncEditAttachments(
        {
          repo: this.repo,
          attachmentsRepo: this.attachmentsRepo,
          eventBus: skipOcr ? undefined : this.eventBus,
        },
        messageId,
        userId,
        body,
        tx,
      );
      removedFileIds = attachmentsChanged.removedFileIds;
      // Накопительное множество упомянутых ДО правки (#239): ever хранит
      // ТОКЕНЫ (личные тэги + сентинел «Все», без разворота). Дифф-пинги
      // только ПЕРВЫЕ личные тэги; broadcast в истории личный тэг не глушит
      // (вердикт владельца 10.10: «@Все → @Анна — Анне высший»).
      const previousEver = readEverMentionedUserIds(message);
      // Токены НОВОЙ версии: сентинел «Все» + только реально уведомлённые личные
      // адресаты (#239, #440: не-участники в ever не попадают).
      const tokenIds = everMentionedFromMatches(body.text, userId, mentionMatches);
      const directNewMentioned = tokenIds.filter((id) => id !== MENTION_ALL_ID);
      let updated = message;
      const formatChanged =
        body.textFormat !== undefined && body.textFormat !== (message.textFormat ?? 'plain');
      if (message.text !== body.text || formatChanged || attachmentsChanged.changed) {
        // Витрина #211: смена текста — замена строк ссылок, состав — Δ видов.
        const nextMentioned =
          message.text !== body.text ? mentionMatches : readMentionedUserIds(message);
        const everMentioned = Array.from(new Set([...previousEver, ...tokenIds]));
        const editDeps = {
          vault: this.vault,
          backlinks: this.backlinks,
          lifecycle: this.lifecycle,
          messages: this.repo,
          threadParticipants: this.threadParticipants,
          eventBus: this.eventBus,
        };
        updated = await applyMessageEditMutation(editDeps, tx, {
          conversationId,
          messageId,
          userId,
          message,
          body,
          attachmentsChanged,
          mentionMatches,
          nextMentioned,
          previousEver,
          everMentioned,
          directNewMentioned,
        });
      }
      return {
        message: updated,
        members: await this.conversations.listMembers([conversationId], tx),
      };
    });
    // #1238 (F1), #1264: отвязанные при правке осиротевшие вложения уходят в корзину ПОСЛЕ коммита tx.
    await purgeOrphanAttachmentsAfterEdit(
      this.attachmentsRepo,
      this.fileTextPurger,
      removedFileIds,
      { storage: this.storage, usageRegistry: this.usageRegistry, actorId: userId },
    );
    return result;
  }
}
