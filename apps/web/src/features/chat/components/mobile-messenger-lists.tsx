import { useMemo, useRef, useState } from 'react';
import {
  totalUnreadBuckets,
  ui,
  type ChatUnreadSummary,
  type ConversationListItem,
  type ProjectMessengerItem,
} from '@nodus/contracts';

import { api } from '../../../shared/api-client.js';
import { useActiveUsersList } from '../../../shared/api/users-list.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { directPeer } from '../../../shared/chat/conversations.js';
import { useScopedConversations } from '../../../shared/chat/chat-queries.js';
import type { MessengerWorkTabId } from '../../../shared/chat/messenger-nav.js';
import { useMessengerProjects } from '../../../shared/chat/project-space-queries.js';
import { useDebouncedValue } from '../../../shared/lib/use-debounced-value.js';
import {
  MobileTabPager,
  type MobileTabItem,
} from '../../../shared/ui/entity-card/mobile-tab-pager.js';
import { filterPeopleForChat } from '../lib/people-search.js';
import { ConversationList } from './conversation-list.js';
import { MessengerPeopleMatches } from './messenger-people-matches.js';
import { MessengerSearchInput, useOutsideDismiss } from './messenger-search-input.js';
import { ProjectList } from './project-space/project-list.js';

export interface MobileMessengerListsProps {
  /** Текущая рабочая вкладка (`chats` | `projects`, #1510). */
  tab: MessengerWorkTabId;
  /** Сводка непрочитанных по 2 рабочим вкладкам (`chats` + `projects` = `total`). */
  unread?: ChatUnreadSummary;
  /** Идентификатор выбранной беседы (для подсветки строки). */
  activeId?: string;
  /** Идентификатор выбранного проекта (для подсветки строки). */
  activeProjectId?: string;
  /** Смена активной вкладки. */
  onTabChange: (tab: MessengerWorkTabId) => void;
  /** Открытие выбранной беседы. */
  onSelect: (conversation: ConversationListItem) => void;
  /** Открытие личного чата по выбранному сотруднику (#1589). */
  onOpenDirectChat?: (userId: string) => void;
  /** Открытие выбранного проекта. */
  onSelectProject: (project: ProjectMessengerItem) => void;
}

/** Мобильная лента вкладки «Чаты» с поиском, фильтром «• Новые» и списком сотрудников (#1589). */
function MobileScopeConversationList({
  scope,
  activeId,
  emptyLabel,
  showClosedToggle,
  onSelect,
  onOpenDirectChat,
}: {
  scope: 'chats';
  activeId?: string;
  emptyLabel: string;
  showClosedToggle?: boolean;
  onSelect: (conversation: ConversationListItem) => void;
  onOpenDirectChat?: (userId: string) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [queryText, setQueryText] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [includeClosed, setIncludeClosed] = useState(false);

  const debouncedSearch = useDebouncedValue(queryText.trim(), 250);
  const search = queryText.trim() === '' ? '' : debouncedSearch;
  const scopedQuery = useScopedConversations(scope, search, includeClosed, unreadOnly);
  const items = useMemo(
    () => scopedQuery.data?.pages.flatMap((page) => page.items) ?? [],
    [scopedQuery.data],
  );

  const meId = useAuthStore((s) => s.user?.id);
  const wantPeopleList = !unreadOnly && (searchFocused || search.length > 0);
  const { data: usersData } = useActiveUsersList({ enabled: wantPeopleList });

  const showPeopleDirectory = searchFocused && search === '' && !unreadOnly;
  useOutsideDismiss(containerRef, showPeopleDirectory, () => setSearchFocused(false));

  const peopleMatches = useMemo(() => {
    if (!wantPeopleList) return [];
    return filterPeopleForChat(usersData?.items ?? [], {
      query: search,
      meId,
    });
  }, [wantPeopleList, search, usersData, meId]);

  const visibleItems = useMemo(() => {
    if (unreadOnly || search === '' || peopleMatches.length === 0) return items;
    const matchedIds = new Set(peopleMatches.map((u) => u.id));
    return items.filter((c) => {
      if (c.type !== 'direct') return true;
      const peer = directPeer(c, meId);
      return !peer || !matchedIds.has(peer.id);
    });
  }, [unreadOnly, search, peopleMatches, items, meId]);

  async function handlePickPerson(userId: string) {
    setQueryText('');
    setSearchFocused(false);
    if (onOpenDirectChat) {
      onOpenDirectChat(userId);
      return;
    }
    try {
      const conversation = await api<ConversationListItem>(`/chat/conversations/direct/${userId}`, {
        method: 'POST',
      });
      onSelect(conversation);
    } catch {
      // Игнорируем отмену или сетевой сбой; тост покажет глобальный обработчик.
    }
  }

  const peopleHeader =
    !unreadOnly && search.length > 0 && peopleMatches.length > 0 ? (
      <MessengerPeopleMatches people={peopleMatches} onPick={(uid) => void handlePickPerson(uid)} />
    ) : undefined;

  return (
    <div ref={containerRef} className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center border-b border-border px-3 py-2">
        <MessengerSearchInput
          value={queryText}
          placeholder={ui.common.searchPlaceholder}
          unreadOnly={unreadOnly}
          searchFocused={!unreadOnly && searchFocused}
          onChange={setQueryText}
          onFocus={() => setSearchFocused(true)}
          onDismissSearch={() => setSearchFocused(false)}
          onToggleUnreadOnly={() =>
            setUnreadOnly((v) => {
              const next = !v;
              if (next) setSearchFocused(false);
              return next;
            })
          }
        />
      </div>
      {showPeopleDirectory ? (
        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto pb-24" data-no-scrollbar>
          <MessengerPeopleMatches
            people={peopleMatches}
            heading={ui.chat.searchPeopleAll}
            onPick={(uid) => void handlePickPerson(uid)}
          />
        </div>
      ) : (
        <ConversationList
          conversations={visibleItems}
          isLoading={scopedQuery.isLoading}
          hasNextPage={scopedQuery.hasNextPage}
          isFetchingNextPage={scopedQuery.isFetchingNextPage}
          onLoadMore={() => void scopedQuery.fetchNextPage()}
          activeId={activeId}
          header={peopleHeader}
          compact={search.length > 0}
          directSectionLabel={peopleHeader ? ui.chat.searchGroupsSection : undefined}
          emptyLabel={
            unreadOnly
              ? ui.chat.projectSpace.unreadOnlyEmpty
              : search.length > 0
                ? ui.chat.searchConversationsEmpty
                : emptyLabel
          }
          showClosedToggle={showClosedToggle}
          includeClosed={includeClosed}
          onToggleIncludeClosed={() => setIncludeClosed((v) => !v)}
          onSelect={onSelect}
        />
      )}
    </div>
  );
}

/** Мобильная вкладка «Проекты» внутри `MobileTabPager`. */
function MobileProjectsTabList({
  activeProjectId,
  onSelectProject,
}: {
  activeProjectId?: string;
  onSelectProject: (project: ProjectMessengerItem) => void;
}) {
  const [includeClosed, setIncludeClosed] = useState(false);
  const query = useMessengerProjects('', includeClosed);
  const projects = useMemo(
    () => query.data?.pages.flatMap((page) => page.items) ?? [],
    [query.data],
  );
  return (
    <ProjectList
      projects={projects}
      isLoading={query.isLoading}
      hasNextPage={query.hasNextPage}
      isFetchingNextPage={query.isFetchingNextPage}
      onLoadMore={() => void query.fetchNextPage()}
      activeProjectId={activeProjectId}
      includeClosed={includeClosed}
      searching={false}
      unreadOnly={false}
      onToggleIncludeClosed={() => setIncludeClosed((v) => !v)}
      onSelect={onSelectProject}
    />
  );
}

/**
 * Мобильный списочный вид мессенджера с горизонтальным свайпом между 2 вкладками:
 * «Чаты» и «Проекты» (#1510). Скрыт на десктопе.
 */
export function MobileMessengerLists({
  tab,
  unread,
  activeId,
  activeProjectId,
  onTabChange,
  onSelect,
  onOpenDirectChat,
  onSelectProject,
}: MobileMessengerListsProps) {
  const tabs = useMemo<MobileTabItem[]>(
    () => [
      { id: 'chats', label: ui.mobile.chat.all, badge: totalUnreadBuckets(unread?.chats) },
      {
        id: 'projects',
        label: ui.mobile.chat.projects,
        badge: totalUnreadBuckets(unread?.projects),
      },
    ],
    [unread],
  );

  return (
    <MobileTabPager
      label={ui.nav.chat}
      tabs={tabs}
      activeId={tab}
      onTabChange={(tabId) => {
        if (tabId === 'chats' || tabId === 'projects') {
          onTabChange(tabId);
        }
      }}
      renderPanel={(tabId) => {
        if (tabId === 'projects') {
          return (
            <MobileProjectsTabList
              activeProjectId={activeProjectId}
              onSelectProject={onSelectProject}
            />
          );
        }
        return (
          <MobileScopeConversationList
            scope="chats"
            activeId={activeId}
            emptyLabel={ui.common.empty}
            onSelect={onSelect}
            onOpenDirectChat={onOpenDirectChat}
          />
        );
      }}
    />
  );
}
