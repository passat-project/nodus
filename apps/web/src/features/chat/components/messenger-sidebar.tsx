import { lazy, Suspense, useRef } from 'react';
import {
  totalUnreadBuckets,
  ui,
  type ChatUnreadSummary,
  type ConversationListItem,
  type ProjectMessengerItem,
  type UserListItem,
} from '@nodus/contracts';

import type { MessengerTabId, MessengerWorkTabId } from '../../../shared/chat/messenger-nav.js';
import { ResizableLeftPane } from '../../../shared/ui/resizable-left-pane.js';
import type { MessengerRecentSearchEntry } from '../lib/messenger-recent-search.js';
import type { CreateConversationKind } from './chat-create-dialog.js';
import { ChatCreateTrigger } from './chat-create-trigger.js';
import { ConversationList } from './conversation-list.js';
import { MessengerPeopleMatches } from './messenger-people-matches.js';
import { MessengerRecentSearch } from './messenger-recent-search.js';
import { MessengerSearchInput, useOutsideDismiss } from './messenger-search-input.js';
import { MobileMessengerLists } from './mobile-messenger-lists.js';
import { ProjectList } from './project-space/project-list.js';

/** Ленивая загрузка диалога создания чата/канала, чтобы не раздувать стартовый бандл. */
const ChatCreateDialog = lazy(() =>
  import('./chat-create-dialog.js').then((m) => ({ default: m.ChatCreateDialog })),
);

/** Ключ сохранения ширины левой панели мессенджера (единый для вкладок «Чаты» и «Проекты»). */
export const MESSENGER_SIDEBAR_STORAGE_KEY = 'nodus-messenger-sidebar-width-v1';
/** Стартовая ширина левой панели мессенджера по умолчанию (вровень с Битрикс24, #1603). */
export const MESSENGER_SIDEBAR_DEFAULT_WIDTH = 440;
/** Минимальная ширина левой панели мессенджера на десктопе. */
export const MESSENGER_SIDEBAR_MIN_WIDTH = 340;
/** Максимальная ширина левой панели мессенджера на десктопе. */
export const MESSENGER_SIDEBAR_MAX_WIDTH = 560;

/** Плейсхолдер строки поиска без троеточий для текущей вкладки мессенджера. */
function searchPlaceholderFor(tab: MessengerTabId): string {
  return tab === 'projects'
    ? ui.chat.projectSpace.searchProjectsPlaceholder
    : ui.common.searchPlaceholder;
}

/**
 * Левая колонка мессенджера (#456, #1510):
 * шапка `h-14` с поиском, 1-клик кнопкой «Только непрочитанные» внутри инпута
 * и кнопкой `+` на вкладке «Чаты»; мобильный 2-вкладочный пейджер (`Чаты | Проекты`).
 */
export function MessengerSidebar({
  tab,
  workTab,
  isMobile,
  unread,
  query,
  search,
  searchFocused = false,
  unreadOnly,
  includeClosed,
  conversationId,
  activeProjectId,
  projectItems,
  projectsLoading,
  tabItems,
  tabLoading,
  hasNextPage,
  isFetchingNextPage,
  peopleMatches,
  recentSearch = [],
  createKind,
  onQueryChange,
  onSearchFocus,
  onDismissSearch,
  onClearRecentSearch,
  onToggleUnreadOnly,
  onToggleIncludeClosed,
  onTabChange,
  onSelectConversation,
  onRevealAndOpen,
  onOpenDirectChat,
  onSelectProject,
  onLoadMore,
  onCreateKindChange,
}: {
  tab: MessengerTabId;
  workTab: MessengerWorkTabId;
  isMobile: boolean;
  unread?: ChatUnreadSummary;
  query: string;
  search: string;
  searchFocused?: boolean;
  unreadOnly: boolean;
  includeClosed: boolean;
  conversationId?: string;
  activeProjectId?: string;
  projectItems: ProjectMessengerItem[];
  projectsLoading: boolean;
  tabItems: ConversationListItem[];
  tabLoading: boolean;
  hasNextPage?: boolean;
  isFetchingNextPage?: boolean;
  peopleMatches: UserListItem[];
  /** Недавний поиск (персональная история, #1827). */
  recentSearch?: MessengerRecentSearchEntry[];
  createKind: CreateConversationKind | null;
  onQueryChange: (value: string) => void;
  onSearchFocus?: () => void;
  onDismissSearch?: () => void;
  onClearRecentSearch?: () => void;
  onToggleUnreadOnly: () => void;
  onToggleIncludeClosed: () => void;
  onTabChange?: (tab: MessengerTabId) => void;
  onSelectConversation: (conversationId: string, type?: string) => void;
  onRevealAndOpen: (conversation: ConversationListItem) => void;
  onOpenDirectChat: (userId: string) => void;
  onSelectProject: (project: ProjectMessengerItem) => void;
  onLoadMore: () => void;
  onCreateKindChange: (kind: CreateConversationKind | null) => void;
}) {
  const isProjectsTab = tab === 'projects';
  const hasUnreadForTab = totalUnreadBuckets(isProjectsTab ? unread?.projects : unread?.chats) > 0;
  const desktopRef = useRef<HTMLElement>(null);
  const showPeopleDirectory =
    !isMobile && tab === 'chats' && searchFocused && search === '' && !unreadOnly;
  useOutsideDismiss(desktopRef, showPeopleDirectory, onDismissSearch);

  const peopleHeader =
    tab === 'chats' && !unreadOnly && search.length > 0 && peopleMatches.length > 0 ? (
      <MessengerPeopleMatches people={peopleMatches} onPick={onOpenDirectChat} />
    ) : undefined;

  const content = (
    <>
      {isMobile && onTabChange ? (
        <MobileMessengerLists
          tab={workTab}
          unread={unread}
          activeId={conversationId}
          activeProjectId={activeProjectId}
          onTabChange={onTabChange}
          onSelect={(conversation) =>
            conversation.hidden
              ? onRevealAndOpen(conversation)
              : onSelectConversation(conversation.id, conversation.type)
          }
          onOpenDirectChat={onOpenDirectChat}
          onSelectProject={onSelectProject}
        />
      ) : null}

      {!isMobile ? (
        <div className="flex h-14 shrink-0 items-center border-b border-border px-2">
          <MessengerSearchInput
            value={query}
            placeholder={searchPlaceholderFor(tab)}
            unreadOnly={unreadOnly}
            showUnreadToggle={hasUnreadForTab || unreadOnly}
            searchFocused={tab === 'chats' && !unreadOnly && searchFocused}
            onChange={onQueryChange}
            onFocus={onSearchFocus}
            onDismissSearch={onDismissSearch}
            onToggleUnreadOnly={onToggleUnreadOnly}
          />
          {tab === 'chats' ? <ChatCreateTrigger onSelectKind={onCreateKindChange} /> : null}
        </div>
      ) : null}

      {createKind ? (
        <Suspense fallback={null}>
          <ChatCreateDialog
            kind={createKind}
            onCreated={(newId) => {
              onCreateKindChange(null);
              onSelectConversation(newId);
            }}
            onClose={() => onCreateKindChange(null)}
          />
        </Suspense>
      ) : null}

      {!(isMobile && onTabChange) ? (
        isProjectsTab ? (
          <ProjectList
            projects={projectItems}
            isLoading={projectsLoading}
            hasNextPage={hasNextPage}
            isFetchingNextPage={isFetchingNextPage}
            onLoadMore={onLoadMore}
            activeProjectId={activeProjectId}
            includeClosed={includeClosed}
            searching={search.length > 0}
            unreadOnly={unreadOnly}
            onToggleIncludeClosed={onToggleIncludeClosed}
            onSelect={onSelectProject}
          />
        ) : showPeopleDirectory ? (
          <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto" data-no-scrollbar>
            <MessengerRecentSearch
              entries={recentSearch}
              people={peopleMatches}
              conversations={tabItems}
              onPickUser={onOpenDirectChat}
              onPickConversation={(entry) => {
                // Закрываем фокус пустого поиска симметрично с выбором сотрудника (#1827),
                // иначе «Недавний поиск» и справочник остаются открытыми вместо списка чатов.
                onDismissSearch?.();
                onSelectConversation(entry.id, entry.conversationType);
              }}
              onClear={onClearRecentSearch}
            />
            <MessengerPeopleMatches
              people={peopleMatches}
              heading={ui.chat.searchPeopleAll}
              onPick={onOpenDirectChat}
            />
          </div>
        ) : (
          <ConversationList
            conversations={tabItems}
            isLoading={tabLoading}
            hasNextPage={hasNextPage}
            isFetchingNextPage={isFetchingNextPage}
            onLoadMore={onLoadMore}
            activeId={conversationId}
            header={peopleHeader}
            compact={search.length > 0}
            directSectionLabel={peopleHeader ? ui.chat.searchGroupsSection : undefined}
            emptyLabel={
              unreadOnly
                ? ui.chat.projectSpace.unreadOnlyEmpty
                : search.length > 0
                  ? ui.chat.searchConversationsEmpty
                  : ui.common.empty
            }
            onSelect={(conversation) =>
              conversation.hidden
                ? onRevealAndOpen(conversation)
                : onSelectConversation(conversation.id, conversation.type)
            }
          />
        )
      ) : null}

      {isMobile && tab === 'chats' ? (
        <ChatCreateTrigger variant="fab" onSelectKind={onCreateKindChange} />
      ) : null}
    </>
  );

  if (isMobile) {
    return (
      <aside ref={desktopRef} className="relative flex min-w-0 flex-1 flex-col bg-card">
        {content}
      </aside>
    );
  }

  return (
    <ResizableLeftPane
      as="aside"
      paneRef={desktopRef}
      storageKey={MESSENGER_SIDEBAR_STORAGE_KEY}
      defaultWidth={MESSENGER_SIDEBAR_DEFAULT_WIDTH}
      minWidth={MESSENGER_SIDEBAR_MIN_WIDTH}
      maxWidth={MESSENGER_SIDEBAR_MAX_WIDTH}
      minOtherWidth={360}
    >
      {content}
    </ResizableLeftPane>
  );
}
