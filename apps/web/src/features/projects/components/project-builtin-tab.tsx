import { lazy, Suspense, type ReactNode } from 'react';
import type { ProjectDetail } from '@nodus/contracts';

import type { ProjectTabId } from '../lib/project-tabs.js';
import { ProjectAboutPanel } from './project-about-panel.js';
import { ProjectChannelTab } from './project-channel-tab.js';
import { ProjectGeneralChatTab } from './project-general-chat-tab.js';
import { ProjectHistoryTab } from './project-history-tab.js';
import { ProjectMembersTab } from './project-members-tab.js';
import { ProjectTasksTab } from './project-tasks-tab.js';

/** Ленивый чанк вкладки «Структура» (#2053): тяжёлое дерево, DnD и диалоги не раздувают стартовый бандл. */
const LazyStructureTab = lazy(() =>
  import('../structure/components/structure-tab.js').then((m) => ({ default: m.StructureTab })),
);

/** Встроенная вкладка карточки проекта — общая для десктопных областей и телефона. */
export function ProjectBuiltinTab({
  tabId,
  project,
  conversationId,
  chatConversationId,
  channelThreadId,
  onChannelThreadChange,
  renderKbTab,
}: {
  tabId: ProjectTabId;
  project: ProjectDetail;
  conversationId: string | null;
  chatConversationId: string | null;
  channelThreadId: string | null;
  onChannelThreadChange: (threadId: string | null) => void;
  renderKbTab?: (projectId: string) => ReactNode;
}) {
  switch (tabId as ProjectTabId) {
    case 'structure':
      return (
        <Suspense fallback={null}>
          <LazyStructureTab
            projectId={project.id}
            canManage={project.access.canManage}
            readOnly={project.archivedAt !== null}
          />
        </Suspense>
      );
    case 'tasks':
      return <ProjectTasksTab projectId={project.id} />;
    case 'about':
      return <ProjectAboutPanel project={project} />;
    case 'kb':
      return renderKbTab ? renderKbTab(project.id) : null;
    case 'chat':
      return <ProjectGeneralChatTab project={project} conversationId={chatConversationId} />;
    case 'channel':
      return (
        <ProjectChannelTab
          project={project}
          conversationId={conversationId}
          channelThreadId={channelThreadId}
          onChannelThreadChange={onChannelThreadChange}
        />
      );
    case 'members':
      return <ProjectMembersTab project={project} />;
    case 'history':
      return <ProjectHistoryTab projectId={project.id} />;
    default:
      return null;
  }
}
