import { randomUUID } from 'node:crypto';
import { stripMentionTokens, stripRichTextToPlain } from '@nodus/contracts';

import type {
  ChatConversationState,
  ChatMemberState,
  ChatThreadReadCursor,
} from '../chat/membership-reader.port.js';
import { PREVIEW_MAX, type NotificationInsert } from './notifications.repository.js';
import {
  isMemberEffectivelyMuted,
  resolveMessageNotifications,
  KIND_PRIORITY,
} from './priority-resolver.js';

/**
 * Чистые сборщики строк журнала из событий чата (без I/O и DI): событие +
 * состояние беседы → `NotificationInsert[]`. Сервис держит тонкие обёртки
 * (шов мокирования для хендлеров), логика и её тесты — здесь.
 */

/** Событие chat.message_sent в форме, нужной сборке (нормализует хендлер). */
export interface MessageSentInsertEvent {
  id: string;
  payload: {
    conversationId: string;
    messageId: string;
    seq: number;
    authorId: string;
    threadRootId: string | null;
    urgent: boolean;
    mentionedUserIds: string[];
    message?: {
      text?: string;
      textFormat?: string;
      reply?: { author?: { id?: string | null } | null } | null;
    } | null;
  };
}

/** Событие chat.message_edited в форме, нужной сборке. */
export interface MessageEditedInsertEvent {
  id: string;
  payload: {
    conversationId: string;
    messageId: string;
    authorId: string;
    text: string;
    /** Формат текста после правки (#720, ADR-0063). */
    textFormat?: string;
    seq: number;
    /** Момент правки (#771): правка после прочтения не уведомляет. */
    editedAt?: string;
    /** Ответ треда — правка уходит только наблюдателям треда (#974). */
    threadRootId?: string | null;
    mentionedUserIds?: string[];
    previousMentionedUserIds?: string[];
    previousMentionedAll?: boolean;
    directMentionedUserIds?: string[];
    /** Осознанная правка с колокольчиком «Уведомить прочитавших» (#1624). */
    notifyReaders?: boolean;
  };
}

/** Превью строки ленты: обрезка по PREVIEW_MAX на границе слова с «…», пустой текст — null. */
function previewOf(text: string): string | null {
  if (text.length === 0) return null;
  if (text.length <= PREVIEW_MAX) return text;
  const sliced = text.slice(0, PREVIEW_MAX - 1);
  const lastSpace = sliced.lastIndexOf(' ');
  const cut = lastSpace >= Math.floor(PREVIEW_MAX * 0.6) ? sliced.slice(0, lastSpace) : sliced;
  return `${cut.trimEnd()}…`;
}

/** Сборка строк журнала из события message_sent (вызывает хендлер). */
export function buildInsertsFromMessageEvent(
  event: MessageSentInsertEvent,
  state: ChatConversationState,
  threadWatcherIds: string[],
  threadReadCursors?: ReadonlyMap<string, ChatThreadReadCursor>,
): NotificationInsert[] {
  // #771/#2021: получатель, уже прочитавший свою область (ленту для корневого
  // сообщения или конкретный тред по `threadReadCursors` для ответа треда)
  // до seq сообщения, уведомления не получает.
  const members = state.members.filter((m) => {
    const readSeq =
      event.payload.threadRootId === null
        ? (m.lastFeedReadSeq ?? m.lastReadSeq ?? 0)
        : threadReadCursors
          ? (threadReadCursors.get(m.userId)?.lastReadSeq ?? 0)
          : (m.lastReadSeq ?? 0);
    return readSeq < event.payload.seq;
  });
  const resolved = resolveMessageNotifications({
    conversationType: state.type,
    authorId: event.payload.authorId,
    urgent: event.payload.urgent,
    threadRootId: event.payload.threadRootId,
    mentionedUserIds: event.payload.mentionedUserIds,
    threadWatcherIds,
    replyToAuthorId: event.payload.message?.reply?.author?.id ?? null,
    members,
  });
  // Превью центра — БЕЗ токенов упоминаний и без сырой разметки Markdown (#224, #720):
  // стрип ДО обрезки, чтобы slice не разрезал токен или тег посередине.
  const rawText = event.payload.message?.text ?? '';
  const text =
    event.payload.message?.textFormat === 'markdown'
      ? stripRichTextToPlain(rawText)
      : stripMentionTokens(rawText);
  return resolved.map((r) => ({
    id: randomUUID(),
    user_id: r.userId,
    priority: r.priority,
    kind: r.kind,
    source_type: 'conversation',
    source_id: event.payload.conversationId,
    source_seq: BigInt(event.payload.seq),
    actor_id: event.payload.authorId,
    preview: previewOf(text),
    urgent_text: r.priority === 'urgent' ? text : null,
    conversation_id: event.payload.conversationId,
    conversation_title: state.title,
    message_id: event.payload.messageId,
    thread_root_id: event.payload.threadRootId,
    event_id: event.id,
  }));
}

/** Сборка строк журнала из события message_edited (#189: правка прилетает
 *  в центр): всем членам беседы кроме редактора, низкий приоритет — счётчик
 *  в чате меняется, центр показывает то же. Высокий chat.mention — только
 *  ПЕРВЫЙ личный тэг (#239 + вердикт 10.10: замена @Все на прямой тэг —
 *  высший): человек упомянут в новой версии, никогда не тэгался лично
 *  (previousMentionedUserIds — личные тэги за историю) и (тэг личный,
 *  либо broadcast-«Все» добавлен этой правкой впервые). Повторные тэги
 *  и убрали-вернули того же — не дёргаем. */
export function buildInsertsFromEditedEvent(
  event: MessageEditedInsertEvent,
  state: ChatConversationState,
  threadWatcherIds: readonly string[] = [],
  threadReadCursors?: ReadonlyMap<string, ChatThreadReadCursor>,
): NotificationInsert[] {
  const rawText = event.payload.text ?? '';
  const text =
    event.payload.textFormat === 'markdown'
      ? stripRichTextToPlain(rawText)
      : stripMentionTokens(rawText);
  const mentioned = new Set(event.payload.mentionedUserIds ?? []);
  // Личные тэги за историю сообщения; broadcast-«Все» в истории отдельно.
  const everDirect = new Set(event.payload.previousMentionedUserIds ?? []);
  const hadAllBefore = event.payload.previousMentionedAll === true;
  const directNew = new Set(event.payload.directMentionedUserIds ?? []);
  const threadRootId = event.payload.threadRootId ?? null;
  const watchers = new Set(threadWatcherIds);
  // #771: правку не уведомляем, если сообщение уже прочитано ПОСЛЕ неё
  // (курсор дошёл до seq и метка чтения позже editedAt). Прочитал раньше
  // правки — уведомление нужно: текст на экране изменился.
  const editedAtMs = event.payload.editedAt ? Date.parse(event.payload.editedAt) : Number.NaN;
  const notifyReaders = event.payload.notifyReaders === true;
  // Изоляция курсоров областей (#971/#1624): для корневых сообщений берём
  // `lastFeedReadSeq`/`lastFeedReadAt` (с фолбэком на `lastReadSeq`/`lastReadAt`
  // для старых фикстур), для ответов треда — курсор из `thread_reads`.
  const readCursorOf = (m: ChatMemberState): { seq: number; at: string | null } => {
    if (threadRootId !== null && threadReadCursors) {
      const tr = threadReadCursors.get(m.userId);
      return { seq: tr?.lastReadSeq ?? 0, at: tr?.lastReadAt ?? null };
    }
    return {
      seq: m.lastFeedReadSeq ?? m.lastReadSeq ?? 0,
      at: m.lastFeedReadAt !== undefined ? m.lastFeedReadAt : (m.lastReadAt ?? null),
    };
  };
  // Отсекаем тех, кто уже перечитал сообщение ПОСЛЕ правки (`areaReadAt >= editedAt`,
  // включая новые @упоминания — текст и упоминание уже видны на экране, #771, #1624).
  const eligible = state.members.filter((m) => {
    if (m.userId === event.payload.authorId) return false;
    const cursor = readCursorOf(m);
    if (cursor.seq < event.payload.seq) return true;
    if (cursor.at == null || Number.isNaN(editedAtMs)) return true;
    const readAtMs = Date.parse(cursor.at);
    return Number.isNaN(readAtMs) || readAtMs < editedAtMs;
  });

  const inserts: NotificationInsert[] = [];
  for (const m of eligible) {
    // Первый личный тэг — high (broadcast в истории его НЕ глушит,
    // вердикт владельца 10.10: «@Все → @Анна — Анне высший»); или
    // первый broadcast («Все» добавлен правкой, человека не тэгали).
    const newlyMentioned =
      mentioned.has(m.userId) &&
      !everDirect.has(m.userId) &&
      (directNew.has(m.userId) || !hadAllBefore);

    if (newlyMentioned) {
      inserts.push({
        id: randomUUID(),
        user_id: m.userId,
        // Личное `@упоминание` из правки пробивает беззвучный режим чата (#2021).
        priority: KIND_PRIORITY['chat.mention'],
        kind: 'chat.mention',
        source_type: 'conversation',
        source_id: event.payload.conversationId,
        source_seq: BigInt(event.payload.seq),
        actor_id: event.payload.authorId,
        preview: previewOf(text),
        urgent_text: null,
        conversation_id: event.payload.conversationId,
        conversation_title: state.title,
        message_id: event.payload.messageId,
        thread_root_id: threadRootId,
        event_id: event.id,
      });
      continue;
    }

    // Обычная тихая правка (`notifyReaders !== true`) никого не будит (#1624).
    if (!notifyReaders) continue;
    // Осознанная правка с колокольчиком уведомляет СТРОГО тех, кто уже читал
    // сообщение ДО правки в его области (`areaReadSeq >= seq`, включая исторических
    // читателей с `lastReadAt == null`), уважает `following` в `project_node` и `watchers` в треде.
    const alreadyReadBeforeEdit = readCursorOf(m).seq >= event.payload.seq;
    if (!alreadyReadBeforeEdit) continue;
    if (state.type === 'project_node' && m.following === false) continue;
    if (threadRootId !== null && !watchers.has(m.userId)) continue;

    inserts.push({
      id: randomUUID(),
      user_id: m.userId,
      priority: isMemberEffectivelyMuted(m) ? 'low' : KIND_PRIORITY['chat.message_edited'],
      kind: 'chat.message_edited',
      source_type: 'conversation',
      source_id: event.payload.conversationId,
      source_seq: BigInt(event.payload.seq),
      actor_id: event.payload.authorId,
      preview: previewOf(text),
      urgent_text: null,
      conversation_id: event.payload.conversationId,
      conversation_title: state.title,
      message_id: event.payload.messageId,
      thread_root_id: threadRootId,
      event_id: event.id,
    });
  }
  return inserts;
}
