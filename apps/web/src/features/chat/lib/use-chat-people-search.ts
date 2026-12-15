import { useMemo } from 'react';
import type { ConversationListItem, UserListItem } from '@nodus/contracts';

import { useActiveUsersList } from '../../../shared/api/users-list.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { directPeer } from '../../../shared/chat/conversations.js';
import { useDebouncedValue } from '../../../shared/lib/use-debounced-value.js';
import { filterPeopleForChat } from './people-search.js';

/**
 * Единый поиск сотрудников и отсев дублей личных бесед для десктопного и
 * мобильного списков чатов (#1589):
 * - использует `{ immediateWhenEmpty: true }`, чтобы при быстром сценарии
 *   «сброс → новый ввод < 250 мс» в поиск не всплывал старый запрос;
 * - мгновенно сбрасывает `search` при очистке строки (`query.trim() === ''`);
 * - загружает активный справочник только при фокусе/поиске в списке чатов;
 * - убирает из нижней секции бесед дубли `direct`-чатов найденных сотрудников.
 */
export function useChatPeopleSearch({
  query,
  searchFocused,
  unreadOnly,
  peopleEnabled,
  debounceDisabled = false,
}: {
  query: string;
  searchFocused: boolean;
  unreadOnly: boolean;
  peopleEnabled: boolean;
  debounceDisabled?: boolean;
}) {
  const meId = useAuthStore((s) => s.user?.id);
  const trimmed = query.trim();
  const debouncedSearch = useDebouncedValue(debounceDisabled ? '' : trimmed, 250, {
    immediateWhenEmpty: true,
  });
  const search = trimmed === '' ? '' : debouncedSearch;

  const wantPeopleList = peopleEnabled && !unreadOnly && (searchFocused || search.length > 0);
  const { data: usersData } = useActiveUsersList({ enabled: wantPeopleList });

  const peopleMatches: UserListItem[] = useMemo(() => {
    if (!wantPeopleList) return [];
    return filterPeopleForChat(usersData?.items ?? [], {
      query: search,
      meId,
    });
  }, [wantPeopleList, search, usersData, meId]);

  const filterConversations = useMemo(
    () => (conversations: ConversationListItem[]) => {
      if (!peopleEnabled || unreadOnly || search === '' || peopleMatches.length === 0) {
        return conversations;
      }
      const matchedIds = new Set(peopleMatches.map((u) => u.id));
      return conversations.filter((c) => {
        if (c.type !== 'direct') return true;
        const peer = directPeer(c, meId);
        return !peer || !matchedIds.has(peer.id);
      });
    },
    [peopleEnabled, unreadOnly, search, peopleMatches, meId],
  );

  return {
    meId,
    search,
    wantPeopleList,
    peopleMatches,
    filterConversations,
  };
}
