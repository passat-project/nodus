import { useMemo, useState } from 'react';
import {
  totalUnreadBuckets,
  ui,
  type ChatUnreadSummary,
  type ConversationListItem,
  type ProjectMessengerItem,
} from '@nodus/contracts';

import { useScopedConversations } from '../../../shared/chat/chat-queries.js';
import type { MessengerWorkTabId } from '../../../shared/chat/messenger-nav.js';
import { useMessengerProjects } from '../../../shared/chat/project-space-queries.js';
import {
  MobileTabPager,
  type MobileTabItem,
} from '../../../shared/ui/entity-card/mobile-tab-pager.js';
import { ConversationList } from './conversation-list.js';
import { ProjectList } from './project-space/project-list.js';

export interface MobileMessengerListsProps {
  /** Текущая рабочая вкладка (`chats` | `projects` | `tasks` | `letters`, #456). */
  tab: MessengerWorkTabId;
  /** Сводка непрочитанных по всем 4 вкладкам. */
  unread?: ChatUnreadSummary;
  /** Идентификатор выбранной беседы (для подсветки строки). */
  activeId?: string;
  /** Идентификатор выбранного проекта (для подсветки строки). */
  activeProjectId?: string;
  /** Смена активной вкладки. */
  onTabChange: (tab: MessengerWorkTabId) => void;
  /** Открытие выбранной беседы. */
  onSelect: (conversation: ConversationListItem) => void;
  /** Открытие выбранного проекта. */
  onSelectProject: (project: ProjectMessengerItem) => void;
}

/** Независимая мобильная лента одного скоупа бесед со своими скелетонами и пагинацией. */
function MobileScopeConversationList({
  scope,
  activeId,
  emptyLabel,
  showClosedToggle,
  onSelect,
}: {
  scope: 'chats' | 'tasks' | 'letters';
  activeId?: string;
  emptyLabel: string;
  showClosedToggle?: boolean;
  onSelect: (conversation: ConversationListItem) => void;
}) {
  const [includeClosed, setIncludeClosed] = useState(false);
  const query = useScopedConversations(scope, '', includeClosed);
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
      showClosedToggle={showClosedToggle}
      includeClosed={includeClosed}
      onToggleIncludeClosed={() => setIncludeClosed((v) => !v)}
      onSelect={onSelect}
    />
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
      onToggleIncludeClosed={() => setIncludeClosed((v) => !v)}
      onSelect={onSelectProject}
    />
  );
}

/**
 * Бесшовный мобильный пейджер 4 списков мессенджера (`Чаты | Проекты | Задачи | Письма`, #456).
 */
export function MobileMessengerLists({
  tab,
  unread,
  activeId,
  activeProjectId,
  onTabChange,
  onSelect,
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
      { id: 'tasks', label: ui.mobile.chat.tasks, badge: totalUnreadBuckets(unread?.tasks) },
      { id: 'letters', label: ui.mobile.chat.letters, badge: totalUnreadBuckets(unread?.letters) },
    ],
    [unread],
  );

  return (
    <MobileTabPager
      label={ui.nav.chat}
      tabs={tabs}
      activeId={tab}
      onTabChange={(tabId) => {
        if (tabId === 'chats' || tabId === 'projects' || tabId === 'tasks' || tabId === 'letters') {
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
        if (tabId === 'tasks') {
          return (
            <MobileScopeConversationList
              scope="tasks"
              activeId={activeId}
              emptyLabel={ui.chat.taskChatsEmpty}
              showClosedToggle
              onSelect={onSelect}
            />
          );
        }
        if (tabId === 'letters') {
          return (
            <MobileScopeConversationList
              scope="letters"
              activeId={activeId}
              emptyLabel={ui.chat.projectSpace.lettersChatsEmpty}
              showClosedToggle
              onSelect={onSelect}
            />
          );
        }
        return (
          <MobileScopeConversationList
            scope="chats"
            activeId={activeId}
            emptyLabel={ui.common.empty}
            onSelect={onSelect}
          />
        );
      }}
    />
  );
}
