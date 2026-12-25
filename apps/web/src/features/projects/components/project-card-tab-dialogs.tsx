import type { ReactNode } from 'react';
import { ui, type PinnedCardTab, type ProjectDetail, type SavedView } from '@nodus/contracts';

import { CardAddTabDialog } from '../../../shared/card-tabs/card-add-tab-dialog.js';
import { CardSourceTabBody } from '../../../shared/card-tabs/card-source-tab-body.js';
import type {
  CardTabHostContext,
  ResolvedSourceTab,
} from '../../../shared/card-tabs/card-tabs-model.js';
import { isProjectViewTabId, savedViewIdOfTab, type ProjectTabId } from '../lib/project-tabs.js';
import { ProjectAddListTabDialog } from './project-add-list-tab-dialog.js';
import { ProjectBuiltinTab } from './project-builtin-tab.js';
import { ProjectViewTab } from './project-view-tab.js';

export interface ProjectCardTabDialogsProps {
  projectId: string;
  canManage: boolean;
  tabHost: CardTabHostContext;
  customCount: number;
  addListGroup: string | null;
  addRegistryGroup: string | null;
  addReportGroup: string | null;
  onCloseList: () => void;
  onCloseRegistry: () => void;
  onCloseReport: () => void;
  onSavedListView: (groupId: string, view: SavedView) => void;
  onAddCustomTab: (tab: PinnedCardTab, groupId: string) => void;
}

/** Рендерит содержимое вкладки карточки проекта (источник, сохранённый список или системная). */
export function renderProjectCardTabPanel(params: {
  tabId: string;
  project: ProjectDetail;
  tabHost: CardTabHostContext;
  sourceByRuntimeId: ReadonlyMap<string, ResolvedSourceTab>;
  viewsById: ReadonlyMap<string, SavedView>;
  conversationId: string | null;
  chatConversationId: string | null;
  channelThreadId: string | null;
  onChannelThreadChange: (threadId: string | null) => void;
  renderKbTab?: (projectId: string) => ReactNode;
}): ReactNode {
  const sourceEntry = params.sourceByRuntimeId.get(params.tabId);
  if (sourceEntry) {
    return <CardSourceTabBody tab={sourceEntry.tab} host={params.tabHost} />;
  }
  if (isProjectViewTabId(params.tabId)) {
    const view = params.viewsById.get(savedViewIdOfTab(params.tabId) ?? '');
    return view ? (
      <ProjectViewTab
        projectId={params.project.id}
        view={view}
        canManage={params.project.access.canManage}
      />
    ) : null;
  }
  return (
    <ProjectBuiltinTab
      tabId={params.tabId as ProjectTabId}
      project={params.project}
      conversationId={params.conversationId}
      chatConversationId={params.chatConversationId}
      channelThreadId={params.channelThreadId}
      onChannelThreadChange={params.onChannelThreadChange}
      renderKbTab={params.renderKbTab}
    />
  );
}

/** Модальные диалоги добавления вкладок в области карточки проекта (список, реестр, отчёт). */
export function ProjectCardTabDialogs({
  projectId,
  canManage,
  tabHost,
  customCount,
  addListGroup,
  addRegistryGroup,
  addReportGroup,
  onCloseList,
  onCloseRegistry,
  onCloseReport,
  onSavedListView,
  onAddCustomTab,
}: ProjectCardTabDialogsProps) {
  return (
    <>
      {addListGroup ? (
        <ProjectAddListTabDialog
          projectId={projectId}
          canManage={canManage}
          open
          onOpenChange={(open) => !open && onCloseList()}
          onSaved={(view) => onSavedListView(addListGroup, view)}
        />
      ) : null}

      {addRegistryGroup ? (
        <CardAddTabDialog
          open
          onOpenChange={(open) => !open && onCloseRegistry()}
          host={tabHost}
          currentCount={customCount}
          onlySources={['registry']}
          onAdd={(tab) => onAddCustomTab(tab, addRegistryGroup)}
        />
      ) : null}

      {addReportGroup ? (
        <CardAddTabDialog
          open
          onOpenChange={(open) => !open && onCloseReport()}
          host={tabHost}
          currentCount={customCount}
          onlySources={['report']}
          title={ui.cardSourceTabs.addReportTab}
          canCreateProjectReport={canManage}
          onAdd={(tab) => onAddCustomTab(tab, addReportGroup)}
        />
      ) : null}
    </>
  );
}
