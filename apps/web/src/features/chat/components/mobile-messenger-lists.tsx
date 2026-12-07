import { useMemo } from 'react';
import { ui, type ConversationListItem } from '@nodus/contracts';

import { useScopedConversations } from '../../../shared/chat/chat-queries.js';
import {
  MobileTabPager,
  type MobileTabItem,
} from '../../../shared/ui/entity-card/mobile-tab-pager.js';
import { ConversationList } from './conversation-list.js';

export interface MobileMessengerListsProps {
  /** Текущая вкладка списка бесед (`chats` — «Все», `tasks` — «Задачи и письма»). */
  tab: 'chats' | 'tasks';
  /** Непрочитанные в личных/групповых чатах и каналах. */
  chatsUnread: number;
  /** Непрочитанные в обсуждениях задач и писем. */
  entitiesUnread: number;
  /** Идентификатор выбранной беседы (для подсветки строки). */
  activeId?: string;
  /** Смена активной вкладки. */
  onTabChange: (tab: 'chats' | 'tasks') => void;
  /** Открытие выбранной беседы. */
  onSelect: (conversation: ConversationListItem) => void;
}

/** Независимая лента одного скоупа бесед со своими скелетонами и бесконечной прокруткой. */
function MobileScopeConversationList({
  scope,
  activeId,
  emptyLabel,
  onSelect,
}: {
  scope: 'all' | 'entities';
  activeId?: string;
  emptyLabel: string;
  onSelect: (conversation: ConversationListItem) => void;
}) {
  const query = useScopedConversations(scope, '');
  const items = useMemo(() => query.data?.pages.flatMap((page) => page.items) ?? [], [query.data]);
  return (
    <ConversationList
      conversations={items}
      isLoading={query.isLoading}
      hasNextPage={query.hasNextPage}
      isFetchingNextPage={query.isFetchingNextPage}
      onLoadMore={() => void query.fetchNextPage()}
      activeId={activeId}
      emptyLabel={emptyLabel}
      onSelect={onSelect}
    />
  );
}

/**
 * Бесшовный мобильный пейджер списков мессенджера (`Все` ↔ `Задачи и письма`, #1283):
 * - использует тот же двухпанельный 60fps `MobileTabPager`, что в карточках задач и проектов;
 * - тихо прогревает соседний скоуп `entities`, чтобы при свайпе соседняя лента выезжала
 *   сразу с беседами (или мягкими скелетонами при медленной сети — без белой вспышки);
 * - FAB создания чата/задачи живёт в `<aside>` снаружи пейджера и не двигается при свайпе.
 */
export function MobileMessengerLists({
  tab,
  chatsUnread,
  entitiesUnread,
  activeId,
  onTabChange,
  onSelect,
}: MobileMessengerListsProps) {
  // Фоновый прогрев соседней вкладки: к моменту свайпа данные уже в кэше TanStack Query.
  useScopedConversations(tab === 'chats' ? 'entities' : 'all', '');

  const tabs = useMemo<MobileTabItem[]>(
    () => [
      { id: 'chats', label: ui.mobile.chat.all, badge: chatsUnread + entitiesUnread },
      { id: 'tasks', label: ui.mobile.chat.work, badge: entitiesUnread },
    ],
    [chatsUnread, entitiesUnread],
  );

  return (
    <MobileTabPager
      label={ui.nav.chat}
      tabs={tabs}
      activeId={tab}
      onTabChange={(tabId) => {
        if (tabId === 'chats' || tabId === 'tasks') onTabChange(tabId);
      }}
      renderPanel={(tabId) => (
        <MobileScopeConversationList
          scope={tabId === 'tasks' ? 'entities' : 'all'}
          activeId={activeId}
          emptyLabel={tabId === 'tasks' ? ui.chat.taskChatsEmpty : ui.common.empty}
          onSelect={onSelect}
        />
      )}
    />
  );
}
