import type { ReactNode } from 'react';
import type { ProjectDetail } from '@nodus/contracts';

import { StructureTab } from '../structure/components/structure-tab.js';
import type { ProjectTabId } from '../lib/project-tabs.js';
import { ProjectAboutPanel } from './project-about-panel.js';
import { ProjectChannelTab } from './project-channel-tab.js';
import { ProjectHistoryTab } from './project-history-tab.js';
import { ProjectMembersTab } from './project-members-tab.js';
import { ProjectTasksTab } from './project-tasks-tab.js';

/** Встроенная вкладка карточки проекта — общая для десктопных областей и телефона. */
export function ProjectBuiltinTab({
  tabId,
  project,
  conversationId,
  renderKbTab,
}: {
  tabId: ProjectTabId;
  project: ProjectDetail;
  conversationId: string | null;
  renderKbTab?: (projectId: string) => ReactNode;
}) {
  switch (tabId as ProjectTabId) {
    case 'structure':
      return (
        <StructureTab
          projectId={project.id}
          canManage={project.access.canManage}
          readOnly={project.status === 'archived'}
        />
      );
    case 'tasks':
      return <ProjectTasksTab projectId={project.id} />;
    case 'about':
      return <ProjectAboutPanel project={project} />;
    case 'kb':
      return renderKbTab ? renderKbTab(project.id) : null;
    case 'channel':
      return <ProjectChannelTab project={project} conversationId={conversationId} />;
    case 'members':
      return <ProjectMembersTab project={project} />;
    case 'history':
      return <ProjectHistoryTab projectId={project.id} />;
    default:
      return null;
  }
}
