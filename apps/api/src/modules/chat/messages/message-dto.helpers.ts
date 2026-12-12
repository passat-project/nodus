import { CHAT_SYSTEM_AUTHOR_ID, ui, type MessageReaction, type UserRef } from '@nodus/contracts';

import { fallbackRef } from './message-reply-preview.js';
import type { ReactionRow } from './messages-reactions.repository.js';

/** Возвращает UserRef автора: для системного сентинела — стабильная заглушка «Система». */
export function authorRefOf(authorId: string, refs: ReadonlyMap<string, UserRef>): UserRef {
  if (authorId === CHAT_SYSTEM_AUTHOR_ID) {
    return {
      id: CHAT_SYSTEM_AUTHOR_ID,
      displayName: ui.chat.systemMessage.systemAuthorName,
      avatarUrl: null,
    };
  }
  return refs.get(authorId) ?? fallbackRef(authorId);
}

/** Группирует массив элементов по строковому ключу в Map. */
export function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const list = map.get(key(item)) ?? [];
    list.push(item);
    map.set(key(item), list);
  }
  return map;
}

/** Агрегирует сырые строки реакций в DTO `MessageReaction[]` для зрителя. */
export function groupReactions(
  rows: ReactionRow[],
  viewerId: string,
  refs: Map<string, UserRef>,
): MessageReaction[] {
  const byEmoji = new Map<string, { users: UserRef[]; mine: boolean }>();
  for (const { emoji, userId } of rows) {
    const agg = byEmoji.get(emoji) ?? { users: [], mine: false };
    agg.users.push(refs.get(userId) ?? fallbackRef(userId));
    if (userId === viewerId) agg.mine = true;
    byEmoji.set(emoji, agg);
  }
  return [...byEmoji.entries()]
    .map(([emoji, { users, mine }]) => ({ emoji, count: users.length, mine, users }))
    .sort((a, b) => b.count - a.count || a.emoji.localeCompare(b.emoji));
}
