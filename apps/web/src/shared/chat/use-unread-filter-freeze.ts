import { useEffect, useState } from 'react';
import type { ConversationListItem } from '@nodus/contracts';

import { captureFrozenUnreadRow, type FrozenUnreadRow } from './unread-filter-freeze.js';

/**
 * Состояние живого фильтра «• Новые» с заморозкой строки открытого чата (#2000):
 * фильтр автоматически выключается, когда непрочитанных не осталось, но
 * открытая строка из «• Новые» остаётся на месте до смены чата или фильтра.
 */
export function useUnreadFilterFreeze({
  hasUnread,
  loaded,
  conversationId,
  resetKey,
  onEnable,
}: {
  hasUnread: boolean;
  loaded: boolean;
  conversationId?: string | null;
  /** Смена ключа (например вкладки мессенджера) сбрасывает фильтр и заморозку. */
  resetKey?: string | number;
  /** Побочный эффект включения фильтра (например погасить фокус поиска). */
  onEnable?: () => void;
}) {
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [frozenUnread, setFrozenUnread] = useState<FrozenUnreadRow | null>(null);
  const [prevResetKey, setPrevResetKey] = useState(resetKey);
  const [prevConversationId, setPrevConversationId] = useState(conversationId);
  if (resetKey !== prevResetKey) {
    setPrevResetKey(resetKey);
    setUnreadOnly(false);
    setFrozenUnread(null);
  }
  // Снимаем заморозку при уходе с замороженного чата внешней навигацией (RightRail, ссылка, «Назад»),
  // не сбрасывая её в промежуточном рендере между кликом по списку и сменой URL.
  if (conversationId !== prevConversationId) {
    const leftFrozen =
      frozenUnread !== null &&
      prevConversationId === frozenUnread.conversationId &&
      conversationId !== frozenUnread.conversationId;
    setPrevConversationId(conversationId);
    if (leftFrozen) setFrozenUnread(null);
  }
  const heldByFrozen =
    unreadOnly && conversationId != null && frozenUnread?.conversationId === conversationId;
  const activeUnreadOnly = unreadOnly && (hasUnread || heldByFrozen);
  useEffect(() => {
    if (unreadOnly && loaded && !hasUnread && !heldByFrozen) setUnreadOnly(false);
  }, [hasUnread, heldByFrozen, loaded, unreadOnly]);
  useEffect(() => {
    if (!conversationId || !unreadOnly) setFrozenUnread(null);
  }, [conversationId, unreadOnly]);

  const frozenFor = (id?: string | null): FrozenUnreadRow | null =>
    activeUnreadOnly && frozenUnread?.conversationId === id ? frozenUnread : null;
  const toggleUnreadOnly = () => {
    if (unreadOnly) setFrozenUnread(null);
    else onEnable?.();
    setUnreadOnly((v) => !v);
  };
  const freezeRowOnSelect = (items: ConversationListItem[], rowId: string) => {
    setFrozenUnread(activeUnreadOnly ? captureFrozenUnreadRow(items, rowId) : null);
  };

  return {
    activeUnreadOnly,
    frozenFor,
    toggleUnreadOnly,
    freezeRowOnSelect,
  };
}
