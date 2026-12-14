import { Search, X } from 'lucide-react';
import {
  ui,
  type ChatUnreadSummary,
  type ConversationListItem,
  type ProjectMessengerItem,
  type UserListItem,
} from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import { cn } from '@nodus/ui/lib/utils';

import type { MessengerTabId, MessengerWorkTabId } from '../../../shared/chat/messenger-nav.js';
import { ChatCreateDialog, type CreateConversationKind } from './chat-create-dialog.js';
import { ChatCreateTrigger } from './chat-create-trigger.js';
import { ConversationList } from './conversation-list.js';
import { MessengerPeopleMatches } from './messenger-people-matches.js';
import { MobileMessengerLists } from './mobile-messenger-lists.js';
import { ProjectList } from './project-space/project-list.js';
import { UnreadFilterToggle } from './unread-filter-toggle.js';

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
  createKind,
  onQueryChange,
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
  createKind: CreateConversationKind | null;
  onQueryChange: (value: string) => void;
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

  return (
    <aside
      className={cn(
        'relative flex flex-col bg-card',
        isMobile ? 'min-w-0 flex-1' : 'w-80 shrink-0 border-r border-border',
      )}
    >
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
          onSelectProject={onSelectProject}
        />
      ) : null}

      {!isMobile ? (
        <div className="flex h-14 shrink-0 items-center border-b border-border px-2">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => onQueryChange(e.target.value)}
              placeholder={searchPlaceholderFor(tab)}
              aria-label={ui.common.search}
              className={cn('h-8 pl-8 text-sm', query ? 'pr-24' : 'pr-[4.75rem]')}
            />
            <div className="absolute top-1/2 right-1 flex -translate-y-1/2 items-center gap-0.5">
              {query ? (
                <button
                  type="button"
                  onClick={() => onQueryChange('')}
                  aria-label={ui.filters.reset}
                  className="flex size-6 items-center justify-center rounded text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3.5" strokeWidth={1.75} />
                </button>
              ) : null}
              <UnreadFilterToggle active={unreadOnly} onToggle={onToggleUnreadOnly} />
            </div>
          </div>
          {tab === 'chats' ? <ChatCreateTrigger onSelectKind={onCreateKindChange} /> : null}
        </div>
      ) : null}

      {createKind ? (
        <ChatCreateDialog
          kind={createKind}
          onCreated={(newId) => {
            onCreateKindChange(null);
            onSelectConversation(newId);
          }}
          onClose={() => onCreateKindChange(null)}
        />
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
        ) : (
          <>
            <MessengerPeopleMatches people={peopleMatches} onPick={onOpenDirectChat} />
            <ConversationList
              conversations={tabItems}
              isLoading={tabLoading}
              hasNextPage={hasNextPage}
              isFetchingNextPage={isFetchingNextPage}
              onLoadMore={onLoadMore}
              activeId={conversationId}
              emptyLabel={unreadOnly ? ui.chat.projectSpace.unreadOnlyEmpty : ui.common.empty}
              onSelect={(conversation) =>
                conversation.hidden
                  ? onRevealAndOpen(conversation)
                  : onSelectConversation(conversation.id, conversation.type)
              }
            />
          </>
        )
      ) : null}

      {isMobile && tab === 'chats' ? (
        <ChatCreateTrigger variant="fab" onSelectKind={onCreateKindChange} />
      ) : null}
    </aside>
  );
}
