import { useCallback, useEffect, useState } from 'react';
import type { ConversationListItem, UserListItem } from '@nodus/contracts';

import {
  clearMessengerRecentSearch,
  loadMessengerRecentSearch,
  pushMessengerRecentSearch,
  recentConversationSearchEntry,
  recentUserSearchEntry,
  type MessengerRecentSearchEntry,
} from './messenger-recent-search.js';

/** Персональная история «Недавний поиск» мессенджера (#1827). */
export function useMessengerRecentSearch(userId: string | null | undefined) {
  const [entries, setEntries] = useState<MessengerRecentSearchEntry[]>(() =>
    loadMessengerRecentSearch(userId),
  );

  useEffect(() => {
    setEntries(loadMessengerRecentSearch(userId));
  }, [userId]);

  const rememberUser = useCallback(
    (user: UserListItem) => {
      setEntries(pushMessengerRecentSearch(userId, recentUserSearchEntry(user)));
    },
    [userId],
  );

  const rememberConversation = useCallback(
    (conversation: ConversationListItem) => {
      setEntries(
        pushMessengerRecentSearch(userId, recentConversationSearchEntry(conversation, userId)),
      );
    },
    [userId],
  );

  const clear = useCallback(() => {
    clearMessengerRecentSearch(userId);
    setEntries([]);
  }, [userId]);

  return { entries, rememberUser, rememberConversation, clear };
}
