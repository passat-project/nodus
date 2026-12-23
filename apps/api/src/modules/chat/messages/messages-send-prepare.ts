/**
 * Подготовка и побочные эффекты транзакции отправки (вынесено из
 * MessagesService — I5: транзакция отправки перевалила порог файла, шаблон
 * messages-edit-attachments). Содержимое — канон send(), вызывается только
 * из него, всегда внутри его транзакции (tx).
 */

import {
  CHAT_EVENTS,
  CHAT_SYSTEM_AUTHOR_ID,
  detectOcrFileKind,
  ErrorCode,
  FILE_EVENTS,
  type OcrSourceKind,
  type SendMessageBody,
  type StickerMeta,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { LetterChatReader } from '../../correspondence/ports/letter-chat-reader.port.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import type { ConversationsRepository } from '../conversations/conversations.repository.js';
import type { StickersRepository, StickerWithPackRow } from '../stickers/stickers.repository.js';
import type { MessageRow } from './message-row.js';
import type { MessagesRepository } from './messages.repository.js';
import { buildReplySnapshot } from './reply-snapshot.js';
import type { ThreadParticipantsRepository } from './thread-participants.repository.js';

/** Стикер (#143): доступ проверяется в транзакции (корпоративный |
 *  владеет | установлен); стикер-сообщение монолитно — текста и
 *  обычных вложений не несёт (модель Telegram, клиентский контракт).
 *  null — обычное сообщение (stickerId не передан). */
export async function resolveSendSticker(
  stickersRepo: Pick<StickersRepository, 'findSticker' | 'findPackAccessible'>,
  body: SendMessageBody,
  userId: string,
  tx: TransactionClient,
): Promise<StickerWithPackRow | null> {
  if (body.stickerId === undefined) return null;
  if (body.text.length > 0 || (body.attachmentIds?.length ?? 0) > 0) {
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'Sticker message cannot carry text or attachments',
    );
  }
  const stickerHit = await stickersRepo.findSticker(body.stickerId, tx);
  if (!stickerHit) throw DomainException.notFound('Sticker not found');
  const accessible = await stickersRepo.findPackAccessible(stickerHit.pack.id, userId, tx);
  if (!accessible) throw DomainException.notFound('Sticker not found');
  return stickerHit;
}

/** Снапшот цитаты (оригинал — только этой беседы: чужое не утекает).
 *  replyOriginalRow — для DTO payload (toFreshDto); null у обоих — без цитаты.
 *  Оригинала нет в этой беседе — 404 (#344): иначе ссылка на сообщение чужой
 *  беседы сохранялась бы и раскрывала его автора/состояние при чтении. */
export async function loadReplyQuote(
  repo: Pick<MessagesRepository, 'findByIdInConversation' | 'attachmentsFor'>,
  conversationId: string,
  body: SendMessageBody,
  tx: TransactionClient,
): Promise<{
  replySnapshot: ReturnType<typeof buildReplySnapshot> | null;
  replyOriginalRow: MessageRow | null;
}> {
  if (!body.replyToId) return { replySnapshot: null, replyOriginalRow: null };
  const replyOriginalRow = await repo.findByIdInConversation(conversationId, body.replyToId, tx);
  if (!replyOriginalRow) throw DomainException.notFound('Reply target not found');
  if (replyOriginalRow.kind === 'system') {
    throw DomainException.forbidden('Cannot reply to system messages');
  }
  const originalAttachments = replyOriginalRow.deletedAt
    ? []
    : await repo.attachmentsFor([replyOriginalRow.id], tx);
  const firstAttachment = originalAttachments[0];
  const sticker = firstAttachment?.kind === 'sticker' ? firstAttachment : null;
  const replySnapshot = buildReplySnapshot(
    {
      authorId: replyOriginalRow.authorId,
      text: replyOriginalRow.text,
      textFormat: replyOriginalRow.textFormat === 'markdown' ? 'markdown' : 'plain',
      deleted: replyOriginalRow.deletedAt !== null,
      attachmentKind:
        (firstAttachment?.kind as 'image' | 'video' | 'voice' | 'file' | 'sticker') ?? null,
      voiceDurationMs:
        firstAttachment?.kind === 'voice' ? (firstAttachment.durationMs ?? null) : null,
      // #288: мини-глиф оригинального стикера в цитате — fileId
      // (url подписывается при чтении) + первый эмодзи пака.
      stickerFileId: sticker?.fileId ?? null,
      stickerEmoji: (sticker?.stickerMeta as StickerMeta | null | undefined)?.emojis[0] ?? null,
      stickerMime: sticker?.mime ?? null,
    },
    body.quoteText ?? null,
  );
  return { replySnapshot, replyOriginalRow };
}

/** Зависимости эффектов ответа в тред (сокращённые Pick — тестируемость). */
export interface ThreadReplyDeps {
  repo: Pick<MessagesRepository, 'countThreadReplies'>;
  threadParticipants: Pick<ThreadParticipantsRepository, 'upsert' | 'advanceReadCursor'>;
  eventBus: Pick<EventBus, 'emit'>;
}

/** Корневой пост канала: автор — участник своего треда с момента публикации
 *  (#1072): уведомления об ответах и точка «есть новые» работают сразу, а не
 *  с первого чужого ответа (аудитория thread_reply и веб-гейт попапов читают
 *  thread_participants). ON CONFLICT DO NOTHING: реплай/кнопка «Следить»
 *  уже могли создать строку с другим source. */
export async function applyRootPostAuthorWatch(
  threadParticipants: Pick<ThreadParticipantsRepository, 'upsert'>,
  input: { rootId: string; userId: string },
  tx: TransactionClient,
): Promise<void> {
  await threadParticipants.upsert(input.rootId, input.userId, 'author', tx);
}

/** Ответ в тред: участники треда, watermark реплайера, первый ответ —
 *  событие THREAD_CREATED (в той же транзакции отправки). */
export async function applyThreadReplyEffects(
  deps: ThreadReplyDeps,
  input: {
    userId: string;
    conversationId: string;
    threadRootId: string;
    threadRoot: MessageRow | null;
    inserted: MessageRow;
  },
  tx: TransactionClient,
): Promise<void> {
  const { userId, conversationId, threadRootId, threadRoot, inserted } = input;
  // Автор корня — участник треда с момента первого ответа (уведомления); системного актора пропускаем.
  if (
    threadRoot &&
    threadRoot.authorId !== userId &&
    threadRoot.authorId !== CHAT_SYSTEM_AUTHOR_ID
  ) {
    await deps.threadParticipants.upsert(threadRootId, threadRoot.authorId, 'author', tx);
  }
  await deps.threadParticipants.upsert(threadRootId, userId, 'replier', tx);
  // Свой ответ = «я видел тред до сюда» (модель Telegram): watermark
  // трэда реплайера доходит до seq ответа — прежние чужие ответы не
  // вспыхивают «непрочитанными» у только что подключившегося.
  await deps.threadParticipants.advanceReadCursor(threadRootId, userId, inserted.seq, tx);
  const priorReplies = await deps.repo.countThreadReplies(threadRootId, inserted.id, tx);
  if (priorReplies === 0) {
    await deps.eventBus.emit(
      tx,
      CHAT_EVENTS.THREAD_CREATED,
      { conversationId, threadRootId, messageId: inserted.id },
      { actorId: userId, aggregateType: 'conversation', aggregateId: conversationId },
    );
  }
}

/** Минимальные метаданные вложения сообщения, нужные для постановки в фоновый OCR. */
export interface OcrEligibleChatAttachment {
  fileId: string;
  name: string;
  mime: string;
  kind: string;
}

/**
 * Публикует `file.ocr_requested` в той же транзакции outbox (I9, #1250) для
 * поддерживаемых вложений чата: PDF/DOCX (`chat_doc`, приоритет 8) и растровых
 * картинок/скриншотов (`chat_image`, приоритет 20). Стикеры, видео и голосовые пропускаются.
 */
export async function emitAttachmentsOcrRequested(
  eventBus: Pick<EventBus, 'emit'>,
  attachments: readonly OcrEligibleChatAttachment[],
  tx: TransactionClient,
): Promise<void> {
  const seenFileIds = new Set<string>();
  for (const attachment of attachments) {
    if (
      attachment.kind === 'sticker' ||
      attachment.kind === 'voice' ||
      attachment.kind === 'video'
    ) {
      continue;
    }
    if (seenFileIds.has(attachment.fileId)) continue;
    const fileKind = detectOcrFileKind(attachment.name, attachment.mime);
    if (!fileKind) continue;
    seenFileIds.add(attachment.fileId);
    const sourceKind: OcrSourceKind = fileKind === 'image' ? 'chat_image' : 'chat_doc';
    await eventBus.emit(
      tx,
      FILE_EVENTS.OCR_REQUESTED,
      { fileId: attachment.fileId, sourceKind },
      { actorId: null, aggregateType: 'file', aggregateId: attachment.fileId },
    );
  }
}

/** Черновик пересылаемого сообщения (комментарий или копия оригинала). */
export interface ForwardMessageDraft {
  text: string;
  /** Формат текста черновика пересылки (#720, ADR-0063). */
  textFormat: string;
  fwd: {
    conversationId: string;
    messageId: string;
    authorId: string;
    threadRootId: string | null;
  } | null;
  sourceId: string | null;
}

/** Проверяет, что среди пересылаемых источников нет опросов и системных сообщений (#1121, #733). */
export function assertForwardSourcesAllowed(sources: readonly Pick<MessageRow, 'kind'>[]): void {
  if (sources.some((s) => s.kind === 'poll')) {
    throw new DomainException(
      ErrorCode.CHAT_POLL_FORWARD_FORBIDDEN,
      'Poll messages cannot be forwarded',
    );
  }
  if (sources.some((s) => s.kind === 'system')) {
    throw DomainException.forbidden('System messages cannot be forwarded');
  }
}

/** Собирает упорядоченный список черновиков пересылки: сопроводительный комментарий + копии источников. */
export function buildForwardDrafts(
  sources: readonly Pick<
    MessageRow,
    'id' | 'conversationId' | 'authorId' | 'threadRootId' | 'text' | 'textFormat'
  >[],
  comment: string | undefined,
  commentFormat?: string,
): ForwardMessageDraft[] {
  const drafts: ForwardMessageDraft[] = [];
  if (comment !== undefined) {
    drafts.push({
      text: comment,
      textFormat: commentFormat ?? 'plain',
      fwd: null,
      sourceId: null,
    });
  }
  for (const source of sources) {
    drafts.push({
      text: source.text,
      textFormat: source.textFormat ?? 'plain',
      fwd: {
        conversationId: source.conversationId,
        messageId: source.id,
        authorId: source.authorId,
        threadRootId: source.threadRootId,
      },
      sourceId: source.id,
    });
  }
  return drafts;
}

/**
 * Проверяет (внутри транзакции `tx` либо до неё), принадлежит ли беседа конфиденциальному
 * или удалённому письму либо конфиденциальной/удалённой задаче (ADR-0050, #1250, #1264):
 * в таких чатах запрещены постановка вложений в фоновый OCR и пересылка сообщений наружу.
 *
 * Fail-closed: если беседа привязана к письму, а порт `letterChat` отсутствует (либо
 * привязана к задаче, а `taskChat.confidentialTaskIds` отсутствует), возвращает `true`.
 */
export async function isConfidentialConversation(
  conversations: Partial<
    Pick<ConversationsRepository, 'findLetterId' | 'findTaskId' | 'findTypeAndPermissions'>
  >,
  letterChat: Pick<LetterChatReader, 'textDeniedLetterIds'> | undefined,
  taskChat: Pick<TaskChatReader, 'confidentialTaskIds'> | undefined,
  conversationId: string,
  tx?: TransactionClient,
  projectReader?: Pick<ProjectReader, 'knowledgeStates'>,
): Promise<boolean> {
  let letterId: string | null = null;
  if (typeof conversations.findLetterId === 'function') {
    letterId = tx
      ? await conversations.findLetterId(conversationId, tx)
      : await conversations.findLetterId(conversationId);
    if (letterId) {
      if (!letterChat) return true;
      const denied = tx
        ? await letterChat.textDeniedLetterIds([letterId], tx)
        : await letterChat.textDeniedLetterIds([letterId]);
      if (denied.has(letterId)) return true;
    }
  }
  let taskId: string | null = null;
  if (typeof conversations.findTaskId === 'function') {
    taskId = tx
      ? await conversations.findTaskId(conversationId, tx)
      : await conversations.findTaskId(conversationId);
    if (taskId) {
      if (!taskChat?.confidentialTaskIds) return true;
      const denied = tx
        ? await taskChat.confidentialTaskIds([taskId], tx)
        : await taskChat.confidentialTaskIds([taskId]);
      if (denied.has(taskId)) return true;
    }
  }
  if (typeof conversations.findTypeAndPermissions === 'function') {
    const meta = tx
      ? await conversations.findTypeAndPermissions(conversationId, tx)
      : await conversations.findTypeAndPermissions(conversationId);
    if (meta) {
      // Fail-closed для бесед с нарушенной ссылочной целостностью сущности.
      if (meta.type === 'letter' && !letterId) return true;
      if (meta.type === 'task' && !taskId) return true;
      if ((meta.type === 'project_chat' || meta.type === 'project_node') && !meta.projectId) {
        return true;
      }
      if (meta.projectId) {
        if (!projectReader) return true;
        const states = await projectReader.knowledgeStates([meta.projectId], tx);
        if (states.get(meta.projectId)?.visibility !== 'open') return true;
      }
    }
  }
  return false;
}

/**
 * Обратно совместимый алиас для проверки конфиденциальности беседы письма (ADR-0050, #1250).
 */
export async function isConfidentialLetterConversation(
  conversations: Pick<ConversationsRepository, 'findLetterId'>,
  letterChat: Pick<LetterChatReader, 'textDeniedLetterIds'> | undefined,
  conversationId: string,
  tx?: TransactionClient,
): Promise<boolean> {
  return isConfidentialConversation(conversations, letterChat, undefined, conversationId, tx);
}

/** Извлекает ссылку на задачу или письмо из типа беседы для подсказки @упоминаний (#440). */
export function resolveConversationEntityRef(conversation: {
  type: string;
  taskId: string | null;
  letterId: string | null;
}): { type: 'task' | 'letter'; id: string } | null {
  if (conversation.type === 'task' && conversation.taskId) {
    return { type: 'task', id: conversation.taskId };
  }
  if (conversation.type === 'letter' && conversation.letterId) {
    return { type: 'letter', id: conversation.letterId };
  }
  return null;
}
