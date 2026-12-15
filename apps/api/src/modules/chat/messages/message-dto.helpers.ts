import {
  CHAT_SYSTEM_AUTHOR_ID,
  chatMessageBlockSchema,
  ui,
  type ChatMessageBlock,
  type MessageReaction,
  type UserRef,
} from '@nodus/contracts';

import { fallbackRef, type ReplySnapshotValue } from './message-reply-preview.js';
import type { MessageRow } from './message-row.js';
import type { ReactionRow } from './messages-reactions.repository.js';

/** Собирает все `userId` из авторов, цитат, пересылок и дополнительных списков для батч-загрузки профилей. */
export function collectMessageUserIds(
  rows: readonly MessageRow[],
  readerIds: ReadonlySet<string>,
  extraIds: ReadonlySet<string>,
): string[] {
  const ids = new Set<string>([...readerIds, ...extraIds]);
  for (const row of rows) {
    if (row.authorId !== CHAT_SYSTEM_AUTHOR_ID) ids.add(row.authorId);
    const snapshot = (row.replySnapshot ?? null) as ReplySnapshotValue | null;
    if (snapshot?.authorId && snapshot.authorId !== CHAT_SYSTEM_AUTHOR_ID) {
      ids.add(snapshot.authorId);
    }
    if (row.fwdAuthorId && row.fwdAuthorId !== CHAT_SYSTEM_AUTHOR_ID) {
      ids.add(row.fwdAuthorId);
    }
  }
  return [...ids];
}

/** Разбирает структурированный блок сообщения (`system`/`poll`/и т.д.); битый payload логирует и отбрасывает. */
export function parseMessageBlock(
  row: MessageRow,
  warn: (meta: { messageId: string; kind: string }, msg: string) => void,
): ChatMessageBlock | null {
  if (row.kind === 'text' || row.payload === null) return null;
  const parsed = chatMessageBlockSchema.safeParse(row.payload);
  if (!parsed.success) {
    warn(
      { messageId: row.id, kind: row.kind },
      'chat: payload сообщения не разобрался — блок не отдаём',
    );
    return null;
  }
  return parsed.data;
}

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
