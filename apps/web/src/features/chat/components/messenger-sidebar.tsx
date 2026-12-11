import { Plus, Search, X } from 'lucide-react';
import {
  ui,
  type ChatUnreadSummary,
  type ConversationListItem,
  type ProjectMessengerItem,
  type UserListItem,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { cn } from '@nodus/ui/lib/utils';

import type { MessengerTabId, MessengerWorkTabId } from '../../../shared/chat/messenger-nav.js';
import { MobileFab } from '../../../shared/ui/mobile-fab.js';
import { openTaskCreate } from '../../../shared/tasks/task-create-store.js';
import { ChatCreateDialog, type CreateConversationKind } from './chat-create-dialog.js';
import { ChatCreateTrigger } from './chat-create-trigger.js';
import { ConversationList } from './conversation-list.js';
import { MessengerPeopleMatches } from './messenger-people-matches.js';
import { MobileMessengerLists } from './mobile-messenger-lists.js';
import { ProjectList } from './project-space/project-list.js';

/** Плейсхолдер строки поиска без троеточий для текущей вкладки мессенджера. */
function searchPlaceholderFor(tab: MessengerTabId): string {
  if (tab === 'projects') return ui.chat.projectSpace.searchProjectsPlaceholder;
  if (tab === 'tasks') return ui.chat.projectSpace.searchTasksPlaceholder;
  if (tab === 'letters') return ui.chat.projectSpace.searchLettersPlaceholder;
  return ui.common.searchPlaceholder;
}

/** Текст пустого состояния для списка бесед текущей вкладки. */
function emptyLabelFor(tab: MessengerTabId): string {
  if (tab === 'tasks') return ui.chat.taskChatsEmpty;
  if (tab === 'letters') return ui.chat.projectSpace.lettersChatsEmpty;
  return ui.common.empty;
}

/**
 * Левая колонка мессенджера (вынесена из `messenger-body.tsx`, I5):
 * шапка `h-14` с поиском и кнопкой `+` строго на «Чатах» и «Задачах» (В4),
 * мобильный 4-вкладочный пейджер, список проектов или список бесед.
 */
export function MessengerSidebar({
  tab,
  workTab,
  isMobile,
  unread,
  query,
  search,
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
              className="h-8 pr-7 pl-8 text-sm"
            />
            {query ? (
              <button
                type="button"
                onClick={() => onQueryChange('')}
                aria-label={ui.filters.reset}
                className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
              >
                <X className="size-4" strokeWidth={1.75} />
              </button>
            ) : null}
          </div>
          {tab === 'chats' ? (
            <ChatCreateTrigger onSelectKind={onCreateKindChange} />
          ) : tab === 'tasks' ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="ml-1.5 shrink-0 text-muted-foreground hover:bg-accent hover:text-foreground"
              aria-label={ui.tasks.createTask}
              title={ui.tasks.createTask}
              onClick={() => openTaskCreate()}
            >
              <Plus className="size-4" strokeWidth={1.75} />
            </Button>
          ) : null}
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
              emptyLabel={emptyLabelFor(tab)}
              showClosedToggle={(tab === 'tasks' || tab === 'letters') && search.length === 0}
              includeClosed={includeClosed}
              onToggleIncludeClosed={onToggleIncludeClosed}
              onSelect={(conversation) =>
                conversation.hidden
                  ? onRevealAndOpen(conversation)
                  : onSelectConversation(conversation.id, conversation.type)
              }
            />
          </>
        )
      ) : null}

      {isMobile ? (
        tab === 'chats' ? (
          <ChatCreateTrigger variant="fab" onSelectKind={onCreateKindChange} />
        ) : tab === 'tasks' ? (
          <MobileFab label={ui.tasks.createTask} onClick={() => openTaskCreate()} />
        ) : null
      ) : null}
    </aside>
  );
}
