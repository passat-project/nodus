import { useEffect, useMemo, useRef, useState } from 'react';
import {
  totalUnreadBuckets,
  ui,
  type ChatUnreadSummary,
  type ConversationListItem,
  type ProjectMessengerItem,
} from '@nodus/contracts';

import { api } from '../../../shared/api-client.js';
import { useScopedConversations } from '../../../shared/chat/chat-queries.js';
import type { MessengerWorkTabId } from '../../../shared/chat/messenger-nav.js';
import { useMessengerProjects } from '../../../shared/chat/project-space-queries.js';
import { useDebouncedValue } from '../../../shared/lib/use-debounced-value.js';
import {
  MobileTabPager,
  type MobileTabItem,
} from '../../../shared/ui/entity-card/mobile-tab-pager.js';
import { useChatPeopleSearch } from '../lib/use-chat-people-search.js';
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
  hasUnread,
  onSelect,
  onOpenDirectChat,
}: {
  scope: 'chats';
  activeId?: string;
  emptyLabel: string;
  showClosedToggle?: boolean;
  hasUnread: boolean;
  onSelect: (conversation: ConversationListItem) => void;
  onOpenDirectChat?: (userId: string) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [queryText, setQueryText] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [includeClosed, setIncludeClosed] = useState(false);
  const activeUnreadOnly = unreadOnly && hasUnread;
  useEffect(() => {
    if (unreadOnly && !hasUnread) setUnreadOnly(false);
  }, [hasUnread, unreadOnly]);

  const { search, peopleMatches, filterConversations } = useChatPeopleSearch({
    query: queryText,
    searchFocused,
    unreadOnly: activeUnreadOnly,
    peopleEnabled: true,
  });
  const scopedQuery = useScopedConversations(scope, search, includeClosed, activeUnreadOnly);
  const items = useMemo(
    () => scopedQuery.data?.pages.flatMap((page) => page.items) ?? [],
    [scopedQuery.data],
  );

  const showPeopleDirectory = searchFocused && search === '' && !activeUnreadOnly;
  useOutsideDismiss(containerRef, showPeopleDirectory, () => setSearchFocused(false));

  const visibleItems = useMemo(() => filterConversations(items), [filterConversations, items]);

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
    !activeUnreadOnly && search.length > 0 && peopleMatches.length > 0 ? (
      <MessengerPeopleMatches people={peopleMatches} onPick={(uid) => void handlePickPerson(uid)} />
    ) : undefined;

  return (
    <div ref={containerRef} className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center border-b border-border px-3 py-2">
        <MessengerSearchInput
          value={queryText}
          placeholder={ui.common.searchPlaceholder}
          unreadOnly={activeUnreadOnly}
          showUnreadToggle={hasUnread}
          searchFocused={!activeUnreadOnly && searchFocused}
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
            activeUnreadOnly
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

/** Мобильная вкладка «Проекты» внутри `MobileTabPager`: единый поиск и «• Новые» со списком проектов (#1619). */
function MobileProjectsTabList({
  activeProjectId,
  hasUnread,
  onSelectProject,
}: {
  activeProjectId?: string;
  hasUnread: boolean;
  onSelectProject: (project: ProjectMessengerItem) => void;
}) {
  const [queryText, setQueryText] = useState('');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [includeClosed, setIncludeClosed] = useState(false);
  const activeUnreadOnly = unreadOnly && hasUnread;
  useEffect(() => {
    if (unreadOnly && !hasUnread) setUnreadOnly(false);
  }, [hasUnread, unreadOnly]);
  // 250мс debounce (единый стандарт со списком чатов и десктопом): ввод символа не плодит лишние HTTP-запросы.
  const search = useDebouncedValue(queryText.trim(), 250, { immediateWhenEmpty: true });
  const query = useMessengerProjects(search, includeClosed, true, activeUnreadOnly);
  const projects = useMemo(
    () => query.data?.pages.flatMap((page) => page.items) ?? [],
    [query.data],
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center border-b border-border px-3 py-2">
        <MessengerSearchInput
          value={queryText}
          placeholder={ui.chat.projectSpace.searchProjectsPlaceholder}
          unreadOnly={activeUnreadOnly}
          showUnreadToggle={hasUnread}
          searchFocused={false}
          onChange={setQueryText}
          onToggleUnreadOnly={() => setUnreadOnly((v) => !v)}
        />
      </div>
      <ProjectList
        projects={projects}
        isLoading={query.isLoading}
        hasNextPage={query.hasNextPage}
        isFetchingNextPage={query.isFetchingNextPage}
        onLoadMore={() => void query.fetchNextPage()}
        activeProjectId={activeProjectId}
        includeClosed={includeClosed}
        searching={search.length > 0}
        unreadOnly={activeUnreadOnly}
        onToggleIncludeClosed={() => setIncludeClosed((v) => !v)}
        onSelect={onSelectProject}
      />
    </div>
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
              hasUnread={totalUnreadBuckets(unread?.projects) > 0}
              onSelectProject={onSelectProject}
            />
          );
        }
        return (
          <MobileScopeConversationList
            scope="chats"
            activeId={activeId}
            emptyLabel={ui.common.empty}
            hasUnread={totalUnreadBuckets(unread?.chats) > 0}
            onSelect={onSelect}
            onOpenDirectChat={onOpenDirectChat}
          />
        );
      }}
    />
  );
}
