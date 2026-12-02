import type { ChatMessage, MessageAttachment } from '@nodus/contracts';
import { ErrorCode, readConversationBodySchema, sendMessageBodySchema } from '@nodus/contracts';

import { http, HttpResponse } from 'msw';

import { demoConversations, demoMessages } from '../../../../shared/mocks/data/chat.js';
import { demoUserListItems } from '../../../../shared/mocks/data/users.js';
import { actorUserRef, getMockActor } from '../../../../shared/mocks/mock-actor.js';
import { findSticker } from './sticker-mock-state.js';
import {
  applyReadReceipt,
  applyThreadReadReceipt,
  buildReplyPreview,
  mockMentionTargets,
  nextMessageSeq,
  revealHiddenConversation,
  threadStatesMock,
  threadWatchersOf,
  uploadedAttachments,
  watchThreadMock,
} from './chat-mock-state.js';

/** Кодирует курсор ленты мока в тот же формат, что серверный `{s: seq}` (base64 JSON). */
function encodeSeqCursor(seq: number): string {
  return btoa(JSON.stringify({ s: seq }));
}

/** Декодирует курсор ленты мока из base64 JSON; при невалидной строке возвращает null. */
function decodeSeqCursor(raw: string | null): number | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(atob(raw)) as { s?: unknown };
    return typeof parsed.s === 'number' ? parsed.s : null;
  } catch {
    return null;
  }
}

/** Мок-хендлеры ленты сообщений, квитанций прочтения, тредов и отправки (вынесено из chat-handlers.ts по I5). */
export const chatMessageHandlers = [
  /** Живые сообщения беседы по id (окно перехода, #380): только участник —
   *  мок считает демо-юзера участником всех бесед. Отсутствующие выпадают. */
  http.get('/api/v1/chat/conversations/:id/messages/lookup', ({ params, request }) => {
    const ids = new Set(
      (new URL(request.url).searchParams.get('ids') ?? '')
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean),
    );
    const conversation = demoConversations.find((c) => c.id === params.id);
    if (!conversation)
      return HttpResponse.json(
        { code: ErrorCode.NOT_FOUND, message: 'Conversation not found' },
        { status: 404 },
      );
    const items = demoMessages
      .filter((m) => m.conversationId === params.id && ids.has(m.id) && !m.deletedAt)
      .sort((a, b) => a.seq - b.seq);
    return HttpResponse.json({ items });
  }),

  /** Сообщения беседы; с threadRootId — тред канала: корень + ответы
   *  (ровно один уровень, корень первым). Просмотры (readAt/readBy) —
   *  watermark-модель #102 раунд 2: двигаются ТОЛЬКО квитанциями
   *  POST /read (applyReadReceipt), выдача ленты их не трогает. */
  http.get('/api/v1/chat/conversations/:id/messages', ({ params, request }) => {
    const url = new URL(request.url);
    const threadRootId = url.searchParams.get('threadRootId');
    const limitRaw = Number(url.searchParams.get('limit') ?? 100);
    const limit = Number.isFinite(limitRaw)
      ? Math.min(Math.max(Math.trunc(limitRaw), 1), 100)
      : 100;
    const before = decodeSeqCursor(url.searchParams.get('cursor'));
    const all = demoMessages
      .filter((m) => m.conversationId === params.id)
      .sort((a, b) => a.seq - b.seq);

    if (threadRootId) {
      const root = before === null ? all.find((m) => m.id === threadRootId) : undefined;
      const replies = all.filter(
        (m) => m.threadRootId === threadRootId && (before === null || m.seq < before),
      );
      const slice = replies.slice(-limit);
      const oldest = slice[0];
      return HttpResponse.json({
        items: root ? [root, ...slice] : slice,
        nextCursor: replies.length > slice.length && oldest ? encodeSeqCursor(oldest.seq) : null,
      });
    }

    // Паритет серверу (#17): последняя страница ASC, курсор — seq её старейшей
    // строки; без курсора — хвост ленты, с курсором — предыдущее окно.
    const eligible = before === null ? all : all.filter((m) => m.seq < before);
    const slice = eligible.slice(-limit);
    return HttpResponse.json({
      items: slice,
      nextCursor: eligible.length > slice.length && slice[0] ? encodeSeqCursor(slice[0].seq) : null,
    });
  }),

  /** Квитанция просмотров (#102 раунд 2; threadRootId — раунд 3): seq самой
   *  новой видимой строки вьюпорта; мок двигает просмотры СВОИХ сообщений до
   *  upToSeq (симуляция собеседника «просматривает видимое по мере
   *  прокрутки», минимально — по квитанции клиента). Идемпотентна. */
  http.post('/api/v1/chat/conversations/:id/read', async ({ params, request }) => {
    const parsed = readConversationBodySchema.safeParse(await request.json());
    if (!parsed.success)
      return HttpResponse.json(
        { code: ErrorCode.VALIDATION_FAILED, message: 'Invalid body' },
        { status: 422 },
      );
    const conversationId = String(params.id);
    if (parsed.data.threadRootId) {
      const root = demoMessages.find(
        (m) => m.id === parsed.data.threadRootId && m.conversationId === conversationId,
      );
      if (!root)
        return HttpResponse.json(
          { code: ErrorCode.NOT_FOUND, message: 'Thread root not found' },
          { status: 404 },
        );
      applyThreadReadReceipt(parsed.data.threadRootId, getMockActor().id, parsed.data.upToSeq);
    }
    const upToSeq = applyReadReceipt(
      conversationId,
      parsed.data.upToSeq,
      parsed.data.threadRootId ?? null,
    );
    if (upToSeq < 0)
      return HttpResponse.json(
        { code: ErrorCode.NOT_FOUND, message: 'Conversation not found' },
        { status: 404 },
      );
    // Ответ — как на сервере (#1127): остаток непрочитанного той же квитанцией.
    return HttpResponse.json({
      upToSeq,
      lastSeq: nextMessageSeq(conversationId) - 1,
      unreadCount: demoConversations.find((c) => c.id === conversationId)?.unreadCount ?? 0,
    });
  }),

  /** Состояния трэдов текущего пользователя (раунд 3): точка «есть новые» на
   *  посте и кнопка «Следить» — только наблюдателям трэда. */
  http.get('/api/v1/chat/conversations/:id/threads/state', ({ params }) =>
    HttpResponse.json({
      items: threadStatesMock(String(params.id), getMockActor().id),
    }),
  ),

  /** Кнопка «Следить/Перестать» в шапке окна треда (toggle, раунд 3). */
  http.post('/api/v1/chat/conversations/:id/threads/:rootId/watch', ({ params }) => {
    const root = demoMessages.find(
      (m) => m.id === String(params.rootId) && m.conversationId === String(params.id),
    );
    if (!root)
      return HttpResponse.json(
        { code: ErrorCode.NOT_FOUND, message: 'Thread root not found' },
        { status: 404 },
      );
    return HttpResponse.json({
      watching: watchThreadMock(String(params.rootId), getMockActor().id),
    });
  }),

  /** Отправка сообщения (sendMessageBodySchema): в тред — с threadRootId,
   * счётчик ответов корня растёт (лента канала читает его без загрузки треда);
   * ответ-цитата — replyToId (+quoteText частичной цитаты), снапшот frozen;
   * вложения — attachmentIds загруженных через POST /chat/attachments (A1). */
  http.post('/api/v1/chat/conversations/:id/messages', async ({ params, request }) => {
    const parsed = sendMessageBodySchema.safeParse(await request.json());
    if (!parsed.success)
      return HttpResponse.json(
        { code: ErrorCode.VALIDATION_FAILED, message: 'Invalid body' },
        { status: 422 },
      );
    const threadRootId = parsed.data.threadRootId ?? null;
    const idempotencyKey = request.headers.get('Idempotency-Key');
    const actorId = getMockActor().id;
    // Паритет серверу (#13): повтор с тем же Idempotency-Key возвращает
    // прежнюю строку (client_message_id), а не плодит дубль и ответы треда.
    if (idempotencyKey) {
      const existing = demoMessages.find(
        (m) =>
          m.conversationId === String(params.id) &&
          m.clientMessageId === idempotencyKey &&
          m.author.id === actorId,
      );
      if (existing) return HttpResponse.json(existing);
    }
    if (threadRootId && !demoMessages.some((m) => m.id === threadRootId)) {
      return HttpResponse.json(
        { code: ErrorCode.NOT_FOUND, message: 'Thread root not found' },
        { status: 404 },
      );
    }
    // Стикер (#143): снапшот-вложение kind='sticker' с метаданными пака —
    // доступ проверяет живой сервер (корпоративный | свой | установленный).
    let stickerAttachment: MessageAttachment | null = null;
    if (parsed.data.stickerId) {
      const hit = findSticker(parsed.data.stickerId);
      if (!hit) {
        return HttpResponse.json(
          { code: ErrorCode.NOT_FOUND, message: 'Sticker not found' },
          { status: 404 },
        );
      }
      const ext = hit.sticker.mime.split('/')[1] ?? 'png';
      stickerAttachment = {
        id: crypto.randomUUID(),
        fileId: hit.sticker.id,
        name: `sticker.${ext}`,
        size: hit.sticker.size,
        mime: hit.sticker.mime,
        kind: 'sticker',
        url: hit.sticker.url,
        thumbnailUrl: null,
        previewKind: 'image',
        pdfUrl: null,
        width: hit.sticker.width,
        height: hit.sticker.height,
        sticker: {
          packId: hit.pack.id,
          packTitle: hit.pack.title,
          packScope: hit.pack.scope,
          emojis: hit.sticker.emojis,
        },
      };
    }
    const attachments = stickerAttachment
      ? [stickerAttachment]
      : (parsed.data.attachmentIds ?? [])
          .map((attachmentId) => uploadedAttachments.get(attachmentId))
          .filter((a): a is MessageAttachment => a !== undefined);
    // Переименования окна отправки (#146): паритет с сервером — имя
    // применяется до сборки DTO сообщения (в живой БД — в транзакции claim).
    for (const rename of parsed.data.attachmentRenames ?? []) {
      const target = attachments.find((a) => a.id === rename.id);
      if (target) target.name = rename.name;
    }
    for (const attachment of attachments) uploadedAttachments.delete(attachment.id);
    revealHiddenConversation(String(params.id)); // активность раскрывает беседу (#103)
    const seq = nextMessageSeq(String(params.id));
    const message: ChatMessage = {
      id: crypto.randomUUID(),
      conversationId: String(params.id),
      seq,
      // Связка темпа с серверной записью (#243): ключ идемпотентности
      // запроса = clientMessageId (паритет живому серверу).
      clientMessageId: idempotencyKey ?? crypto.randomUUID(),
      author: actorUserRef(),
      text: parsed.data.text,
      replyToId: parsed.data.replyToId ?? null,
      reply: parsed.data.replyToId
        ? buildReplyPreview(parsed.data.replyToId, parsed.data.quoteText)
        : null,
      deletedAt: null,
      pinned: false,
      forwardedFrom: null,
      threadRootId,
      threadRepliesCount: 0,
      reactions: [],
      attachments,
      editedAt: null,
      readAt: null,
      readBy: [],
      urgent: parsed.data.urgent ?? false,
      mentionedUserIds: [],
      linkPreview: null,
      createdAt: new Date().toISOString(),
    };
    demoMessages.push(message);
    if (threadRootId) {
      const root = demoMessages.find((m) => m.id === threadRootId);
      if (root) root.threadRepliesCount += 1;
      // Ответ в трэд делает наблюдателем (паритет серверу, раунд 3).
      const watchers = threadWatchersOf(threadRootId);
      if (!watchers.has(getMockActor().id)) watchers.set(getMockActor().id, 0);
    }
    // @упоминания (#176): токены `@[текст](user:id)` → снапшот сообщения
    // + упомянутые — наблюдатели трэда этого сообщения (паритет серверу).
    const mentionIds = mockMentionTargets(parsed.data.text, actorId, (id) =>
      demoUserListItems.some((u) => u.id === id),
    );
    message.mentionedUserIds = mentionIds;
    for (const mentionedId of mentionIds) {
      const watchers = threadWatchersOf(threadRootId ?? message.id);
      if (!watchers.has(mentionedId)) watchers.set(mentionedId, 0);
    }
    const conversation = demoConversations.find((c) => c.id === params.id);
    if (conversation && !threadRootId) conversation.lastMessage = message;
    // Новое сообщение снимает «Посмотреть позже»: счётчик снова виден.
    // Отправка ГАСИТ черновик (контракт #91, урок tdesktop#26236): сервер
    // делает это в транзакции отправки, а не клиент по клику «Отправить».
    if (conversation) {
      conversation.snoozed = false;
      conversation.draft = null;
    }
    return HttpResponse.json(message, { status: 201 });
  }),
];
