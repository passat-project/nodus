import { ui } from '@nodus/contracts';

import type { KbSpaceSearchMeta } from '../../core/ports/kb-visibility.port.js';
import type { ChatConversationRef } from '../chat/membership-reader.port.js';
import type { VisibleFileContextRow } from './search.repository.js';

/** Минимальный контекст подписей, общий для `search-hit.mapper.ts` и хелперов. */
export interface SearchLabelContext {
  conversations: ReadonlyMap<string, ChatConversationRef>;
  taskNumbers: ReadonlyMap<string, number>;
  letterNumbers: ReadonlyMap<string, string>;
  kbSpaces?: ReadonlyMap<string, KbSpaceSearchMeta>;
}

const str = (value: unknown): string | null =>
  typeof value === 'string' && value !== '' ? value : null;
const num = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/** Подпись беседы сообщения: «чат задачи ПП-123» / «чат письма Вх-…» / название. */
export function conversationLabel(
  conversation: ChatConversationRef | undefined,
  ctx: SearchLabelContext,
): string {
  if (!conversation) return ui.search.types.message;
  if (conversation.type === 'task') {
    const number = conversation.taskId ? ctx.taskNumbers.get(conversation.taskId) : undefined;
    return number ? `${ui.search.messageInTaskChat} ПП-${number}` : ui.search.messageInTaskChat;
  }
  if (conversation.type === 'letter') {
    const regNumber = conversation.letterId
      ? ctx.letterNumbers.get(conversation.letterId)
      : undefined;
    return regNumber
      ? `${ui.search.messageInLetterChat} ${regNumber}`
      : ui.search.messageInLetterChat;
  }
  if (conversation.isSelfNotes) return ui.chat.notes;
  return conversation.title ?? ui.search.types.message;
}

/** Формирует человеческую подпись видимого источника файла («Письмо: Вх-…», «Задача: ПП-…», «Чат …», #1833). */
export function fileContextLabel(parent: VisibleFileContextRow, ctx: SearchLabelContext): string {
  switch (parent.source_type) {
    case 'letter': {
      const reg = str(parent.payload['regNumber']);
      return reg ? `${ui.search.contextLetter} ${reg}` : parent.title || ui.search.contextLetter;
    }
    case 'task': {
      const taskNum = num(parent.payload['number']);
      return taskNum
        ? `${ui.search.contextTask} ПП-${taskNum}`
        : parent.title || ui.search.contextTask;
    }
    case 'message': {
      const conv = parent.conversation_id
        ? ctx.conversations.get(parent.conversation_id)
        : undefined;
      return conversationLabel(conv, ctx);
    }
    case 'kb_page': {
      const space = parent.space_id ? ctx.kbSpaces?.get(parent.space_id) : undefined;
      return parent.title
        ? space
          ? `${space.name} · ${parent.title}`
          : parent.title
        : (space?.name ?? ui.search.types.kb_page);
    }
  }
}

/**
 * Снимает ведущий префикс `${authorName}: ` в сниппете эпизода чата устойчиво к маркерам
 * подсветки `\u0001`/`\u0002`, которые `snippetAround` мог расставить внутри имени автора (#1269).
 * Если маркер `\u0001` открылся внутри имени и тянется в тело реплики, восстанавливает `\u0001`.
 */
export function stripHighlightedAuthorPrefix(snippet: string, authorName: string | null): string {
  const cleanAuthor = authorName?.trim() ?? '';
  if (!cleanAuthor || snippet.length === 0) return snippet;
  const expected = `${cleanAuthor}: `;
  let pos = 0;
  let expIdx = 0;
  let inMark = false;
  while (pos < snippet.length && expIdx < expected.length) {
    const ch = snippet[pos]!;
    if (ch === '\u0001') {
      inMark = true;
      pos += 1;
      continue;
    }
    if (ch === '\u0002') {
      inMark = false;
      pos += 1;
      continue;
    }
    if (ch !== expected[expIdx]) return snippet;
    pos += 1;
    expIdx += 1;
  }
  if (expIdx < expected.length) return snippet;
  while (pos < snippet.length && snippet[pos] === '\u0002') {
    inMark = false;
    pos += 1;
  }
  const rest = snippet.slice(pos);
  return inMark && rest.length > 0 ? `\u0001${rest}` : rest;
}
