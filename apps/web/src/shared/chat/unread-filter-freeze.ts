import type { ConversationListItem } from '@nodus/contracts';

/** Замороженная строка активной беседы в фильтре «• Новые» (#2000). */
export interface FrozenUnreadRow {
  conversationId: string;
  /** Позиция строки в списке на момент открытия — чтобы список не прыгал. */
  index: number;
  row: ConversationListItem;
}

/** Запоминает строку выбранной беседы перед открытием (null — её нет в списке). */
export function captureFrozenUnreadRow(
  items: readonly ConversationListItem[],
  conversationId: string,
): FrozenUnreadRow | null {
  const index = items.findIndex((item) => item.id === conversationId);
  if (index < 0) return null;
  return { conversationId, index, row: items[index]! };
}

/**
 * Возвращает список «• Новые» с замороженной строкой активной беседы — по
 * методике плашки «Непрочитанные сообщения» (`UnreadBar::freezed`, #845):
 * пока чат открыт, его строка остаётся на месте, даже если прочтение уже
 * убрало её из unreadOnly-кэша; при переходе в другой чат/выключении фильтра
 * заморозка снимается и серверный список снова честный.
 */
export function withFrozenUnreadRow(
  items: readonly ConversationListItem[],
  frozen: FrozenUnreadRow | null,
  latest?: ConversationListItem | null,
): ConversationListItem[] {
  if (!frozen) return [...items];
  if (items.some((item) => item.id === frozen.conversationId)) return [...items];
  const row = latest ?? frozen.row;
  const at = Math.max(0, Math.min(frozen.index, items.length));
  return [...items.slice(0, at), row, ...items.slice(at)];
}
