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
import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import {
  FILE_TEXT_PURGER,
  type FileTextPurger,
} from '../../../core/ports/file-text-purger.port.js';
import { decodeCursor, encodeCursor } from '../../../core/pagination/cursor.util.js';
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
import { TASK_CHAT_READER, type TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import { MessageDtoMapper, readEverMentionedUserIds } from './message-dto.mapper.js';
import { readMentionedUserIds } from './message-mentioned.js';
import {
  addMentionWatchers,
  everMentionedFromMatches,
  resolveEntityMentionInvite,
  resolveMentionTargets,
} from './mentions.js';
import { assertUrgentSendAllowedBy } from './send-urgent.policy.js';
import type { MessageRow } from './message-row.js';
import { MessagesRepository } from './messages.repository.js';
import { MessagesWriteRepository } from './messages-write.repository.js';
import { MessagesLifecycleRepository } from './messages-lifecycle.repository.js';
import { MessagesReadStateRepository } from './messages-read-state.repository.js';
import {
  applyMessageEditMutation,
  assertCanPostRoot,
  assertReplaySameConversation,
  loadValidatedThreadRoot,
} from './messages-send-guards.js';
import {
  applyRootPostAuthorWatch,
  applyThreadReplyEffects,
  isConfidentialConversation,
  loadReplyQuote,
  resolveConversationEntityRef,
  resolveSendSticker,
} from './messages-send-prepare.js';
import { AttachmentsRepository } from './attachments.repository.js';
import { ThumbnailQueue } from './thumbnail.queue.js';
import { warmMissingPreviews } from './preview-warmup.js';
import { ThreadParticipantsRepository } from './thread-participants.repository.js';
import { ThreadReadsRepository } from './thread-reads.repository.js';
import { VaultWriteRepository } from '../vault/vault-write.repository.js';
import {
  assertMessageEditable,
  attachSendFiles,
  emitMessageSentEvent,
  purgeOrphanAttachmentsAfterEdit,
  syncEditAttachments,
} from './messages-edit-attachments.js';
import { StickersRepository } from '../stickers/stickers.repository.js';
import { buildPollBlock, buildPollDraft } from '../polls/poll-draft.js';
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
  ) {}

  // ===== Чтение =====

  /** Страница ленты/треда (ASC в странице, курсор назад по seq). Курсор
   *  прочтения НЕ двигает (#102 раунд 2): просмотр = видимость в вьюпорте,
   *  квитанции — POST /read от клиента. */
  async list(
    userId: string,
    conversationId: string,
    query: ListMessagesQuery,
  ): Promise<Paginated<ChatMessage>> {
    const membership = await this.conversations.findMembership(conversationId, userId);
    if (!membership) {
      // Читатель-решающий (#433) видит ленту, но не становится участником.
      const taskId = await this.conversations.findTaskId(conversationId);
      if (!taskId || !this.taskChat || !(await this.taskChat.isDecider(taskId, userId))) {
        throw DomainException.notFound('Conversation not found');
      }
    }
    const beforeSeq = query.cursor
      ? BigInt(decodeCursor(query.cursor, messageCursorSchema).s)
      : null;
    const { rows, hasMore } = await this.repo.listPage(conversationId, {
      limit: query.limit,
      beforeSeq,
      threadRootId: query.threadRootId ?? null,
    });
    const members = await this.conversations.listMembers([conversationId]);
    const items = await this.mapper.toDtos(rows, { viewerId: userId, members });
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
      const membership = await this.conversations.findMembership(conversationId, userId, tx);
      if (!membership) throw DomainException.notFound('Conversation not found');
      const lastSeq = await this.conversations.findLastSeq(conversationId, tx);
      if (lastSeq === null) throw DomainException.notFound('Conversation not found');
      const target = lastSeq < BigInt(upToSeq) ? lastSeq : BigInt(upToSeq);
      if (threadRootId !== undefined) {
        const root = await this.repo.findByIdInConversation(conversationId, threadRootId, tx);
        if (!root || root.threadRootId !== null) {
          throw DomainException.notFound('Thread root not found');
        }
      }
      const { advanced, lastReadAt } = await this.readState.advanceReadCursor(
        conversationId,
        userId,
        target,
        tx,
        // #971: квитанция треда двигает курсор беседы (бейдж непрочитанного),
        // но не курсор ленты — «Просмотрено» ленты не пересекает границу треда.
        { feed: threadRootId === undefined },
      );
      let threadAdvanced = false;
      if (threadRootId !== undefined) {
        // Тихо: событие беседы ниже уже инвалидирует thread-state клиентам.
        await this.threadParticipants.advanceReadCursor(threadRootId, userId, target, tx);
        // Квитанция «Просмотрено» ответов треда (#971): пишется любому
        // участнику беседы, участие в треде (уведомления) не меняется.
        threadAdvanced = await this.threadReads.advance(threadRootId, userId, target, tx);
      }
      // Остаток непрочитанного — тем же предикатом, что список бесед, в этой же
      // транзакции: клиент применяет число сервера, а не угадывает (#1127).
      // #771: число входит в событие — другое устройство того же сотрудника
      // гасит бейдж точно, без ожидания опроса.
      const unreadCount = await this.conversations.unreadCountFor(conversationId, userId, tx);
      if (advanced || threadAdvanced) {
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
            readAt:
              !advanced && threadAdvanced
                ? new Date().toISOString()
                : (lastReadAt ?? new Date()).toISOString(),
            // #771: точный остаток и последний seq беседы для синхронизации других устройств.
            unreadCount,
            lastSeq: Number(lastSeq),
          },
          { actorId: userId, aggregateType: 'conversation', aggregateId: conversationId },
        );
      }
      // #456 UI-пакет: заглушка — в Пакете 2 бакеты из UNREAD_BUCKETS_LATERAL.
      return {
        upToSeq: Number(target),
        lastSeq: Number(lastSeq),
        unreadCount,
        unread: { important: 0, normal: unreadCount, quiet: 0 },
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
    // @упоминания (#176): токены → активные участники беседы, ДО tx (repro
    // chat-reliability: второе соединение пула внутри tx голодает его).
    // Опрос (#1121) — не текст с упоминаниями: разбор не нужен.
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
    // ADR-0050 (#1250, #1264): в чате конфиденциального письма или задачи OCR вложений запрещён (ДО tx).
    const skipOcr =
      body.poll || (body.attachmentIds?.length ?? 0) === 0
        ? false
        : await isConfidentialConversation(
            this.conversations,
            this.letterChat,
            this.taskChat,
            conversationId,
          );
    let entityRef: { type: 'task' | 'letter'; id: string } | null = null;
    const txResult = await this.txRunner.run(async (tx) => {
      const membership = await this.conversations.findMembership(conversationId, userId, tx);
      if (!membership) throw DomainException.notFound('Conversation not found');

      // Быстрый replay: тот же ключ уже зафиксирован — побочные эффекты сделаны.
      const existing = await this.writes.findExisting(userId, clientMessageId, tx);
      if (existing) {
        assertReplaySameConversation(existing.conversationId, conversationId);
        return {
          message: existing,
          members: await this.conversations.listMembers([conversationId], tx),
          replayed: true,
        };
      }

      const conversation = await this.conversations.findTypeAndPermissions(conversationId, tx);
      if (!conversation) throw DomainException.notFound('Conversation not found');
      entityRef = resolveConversationEntityRef(conversation);
      // Опрос (#1121): черновик собирается после типа беседы (в личной
      // анонимность принудительно выключается). Опрос — корневой пост.
      const pollDraft = body.poll ? buildPollDraft(body.poll, conversation.type) : null;
      const threadRootId = pollDraft === null ? (body.threadRootId ?? null) : null;

      // «Важное сообщение» (#100): лимит отправителя и потолок участников —
      // на бэкенде (I8); политика — чистая функция send-urgent.policy.ts.
      const urgent = pollDraft === null ? (body.urgent ?? false) : false;
      if (urgent) {
        await this.writes.lockUrgentLimit(userId, tx);
        await assertUrgentSendAllowedBy({
          conversationType: conversation.type,
          countMembers: () => this.conversations.countMembers(conversationId, tx),
          countUrgentSent: () =>
            this.writes.countUrgentSentSince(userId, new Date(Date.now() - 24 * 3600 * 1000), tx),
        });
      }

      if (threadRootId === null) {
        await assertCanPostRoot(this.projectChat, actor, membership, conversation);
      }

      const threadRoot = await loadValidatedThreadRoot(this.repo, conversationId, threadRootId, tx);

      // Стикер (#143) и снапшот цитаты — messages-send-prepare.ts (I5).
      // Опрос — самостоятельный корневой пост: ни стикера, ни цитаты.
      const stickerHit =
        pollDraft === null ? await resolveSendSticker(this.stickersRepo, body, userId, tx) : null;
      const { replySnapshot, replyOriginalRow } =
        pollDraft === null
          ? await loadReplyQuote(this.repo, conversationId, body, tx)
          : { replySnapshot: null, replyOriginalRow: null };

      const seq = await this.writes.allocateSeqs(conversationId, 1, tx);
      const inserted = await this.writes.insertMessage(
        {
          id: randomUUID(),
          conversationId,
          seq,
          authorId: userId,
          clientMessageId,
          text: pollDraft?.question ?? body.text,
          textFormat: pollDraft === null ? (body.textFormat ?? 'plain') : 'plain',
          replyToId: pollDraft === null ? (body.replyToId ?? null) : null,
          replySnapshot,
          threadRootId,
          fwd: null,
          urgent,
          mentionedUserIds: mentionMatches,
          everMentionedUserIds: pollDraft === null ? everMentioned : [],
          createdAt: new Date(),
          kind: pollDraft === null ? 'text' : 'poll',
          payload: pollDraft === null ? null : buildPollBlock(pollDraft),
        },
        tx,
      );
      if (!inserted) {
        // Редкая гонка: фиксация конкурента между SELECT и INSERT — реплей.
        const raced = await this.writes.findExisting(userId, clientMessageId, tx);
        if (!raced) throw new Error('send: ON CONFLICT returned nothing and no existing row');
        return {
          message: raced,
          members: await this.conversations.listMembers([conversationId], tx),
          replayed: true,
        };
      }

      // Опрос (#1121): статический опрос + варианты в той же транзакции, до
      // DTO/события — свежий DTO уже несёт динамику.
      if (pollDraft !== null) {
        if (!this.polls) throw new Error('MessagesService: PollsRepository is not available');
        await this.polls.createForMessage(tx, inserted.id, pollDraft, userId);
      }
      // Вложения: стикер — прямая вставка со снапшотом пака (#143), обычные —
      // одноразовый claim трея + авто-транскрибация и фоновый OCR в той же tx (I5, #1250).
      const attachmentsForMessage = await attachSendFiles(
        {
          stickersRepo: this.stickersRepo,
          writes: this.writes,
          voiceTranscribe: this.voiceTranscribe,
          eventBus: this.eventBus,
        },
        {
          messageId: inserted.id,
          userId,
          body,
          isPoll: pollDraft !== null,
          stickerHit,
          skipOcr,
        },
        tx,
      );
      // Витрина #211: проекция ссылок + Δ денормализованных счётчиков (та же
      // tx; стикеры видом 'sticker' в счётчиках не участвуют). Вопрос опроса
      // не даёт превью ссылок — текст для витрины пуст.
      await this.vault.applyMessageSent(
        tx,
        inserted,
        attachmentsForMessage,
        pollDraft === null ? body.text : '',
      );
      // Стикер не гасит черновик композера (keepDraft, #143): набранный текст
      // остаётся жить в PUT /draft после отправки стикера. Опрос создаётся
      // отдельным окном — набранный текст композера тоже сохраняется.
      if (pollDraft === null && stickerHit === null) {
        await this.drafts.clearDraft(conversationId, userId, tx);
      }
      await this.memberships.unsnooze(conversationId, userId, tx);
      // Активность раскрывает беседу скрывшим её участникам (#103).
      await this.memberships.revealHidden(conversationId, tx);
      if (threadRootId === null) {
        await this.writes.touchLastMessageAt(conversationId, tx);
        // Корневой пост канала — автор наблюдатель своего треда с публикации
        // (#1072): без строки участия уведомления об ответах приходили
        // только после первого собственного ответа автора в треде.
        if (conversation.type === 'project_channel') {
          await applyRootPostAuthorWatch(
            this.threadParticipants,
            { rootId: inserted.id, userId },
            tx,
          );
        }
      } else {
        await applyThreadReplyEffects(
          { repo: this.repo, threadParticipants: this.threadParticipants, eventBus: this.eventBus },
          { userId, conversationId, threadRootId, threadRoot, inserted },
          tx,
        );
      }
      // @упоминания (раунд 3): упомянутые — наблюдатели трэда этого сообщения
      // (для корневого — его будущего треда); соответствие решено до tx.
      await addMentionWatchers(
        this.threadParticipants,
        tx,
        threadRootId ?? inserted.id,
        mentionMatches,
        userId,
      );

      const members = await this.conversations.listMembers([conversationId], tx);
      // Полный DTO в payload (раунд 3): клиенты применяют событие локально по
      // seq без рефеча («буря рефечей»); собираем из данных транзакции.
      // Опрос (#1121): DTO viewer-specific (права/итоги автора), в общий
      // broadcast его класть нельзя — каждый клиент рефечит под себя.
      const payloadMessage =
        pollDraft === null
          ? await this.mapper.toFreshDto(inserted, {
              viewerId: userId,
              members,
              replyOriginal: replyOriginalRow,
              attachments: attachmentsForMessage,
              tx,
            })
          : null;
      await emitMessageSentEvent(this.eventBus, tx, {
        conversationId,
        inserted,
        userId,
        threadRootId,
        urgent,
        mentionMatches,
        payloadMessage,
      });
      return { message: inserted, members, replayed: false };
    });

    if (!txResult.replayed && entityRef && !body.poll) {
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
      if (mentionInvite) return { ...txResult, mentionInvite };
    }
    return txResult;
  }

  // ===== Правка =====

  /** Правка (#188): текст + опционально полный состав вложений. Только автор, без давности. */
  async edit(
    userId: string,
    conversationId: string,
    messageId: string,
    body: EditMessageBody,
  ): Promise<{ message: MessageRow; members: MemberRow[] }> {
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
        updated = await applyMessageEditMutation(
          {
            vault: this.vault,
            lifecycle: this.lifecycle,
            threadParticipants: this.threadParticipants,
            eventBus: this.eventBus,
          },
          tx,
          {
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
          },
        );
      }
      return {
        message: updated,
        members: await this.conversations.listMembers([conversationId], tx),
      };
    });
    // #1264 (ADR-0050): отвязанные при правке осиротевшие вложения очищают OCR-кэш ПОСЛЕ коммита tx.
    await purgeOrphanAttachmentsAfterEdit(
      this.attachmentsRepo,
      this.fileTextPurger,
      removedFileIds,
    );
    return result;
  }
}
