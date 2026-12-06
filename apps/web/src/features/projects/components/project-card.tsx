import { useMemo, useRef, type ReactNode } from 'react';
import { ui } from '@nodus/contracts';

import { CardHeaderActionsPortal } from '../../../app/shell/card-header-actions.js';
import { kbAvailableForModules } from '../../../shared/api/kb-available.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { useProjectConversation } from '../../../shared/chat/chat-queries.js';
import { ChatSidePanel, ChatPanelToggle } from '../../../shared/chat/chat-side-panel.js';
import { CardLayoutButton } from '../../../shared/ui/entity-card/card-layout-button.js';
import { CardTabAreas } from '../../../shared/ui/entity-card/card-tab-areas.js';
import type { CardTabDef } from '../../../shared/ui/entity-card/card-tab-strip.js';
import { PANEL_HIDDEN_HINT } from '../../../shared/ui/entity-card/card-width-hint.js';
import {
  mergeAllGroups,
  splitActiveTab,
} from '../../../shared/ui/entity-card/card-tabs-actions.js';
import { useCardTabs } from '../../../shared/ui/entity-card/use-card-tabs.js';
import { CARD_TAB_WIDTH, solveCardWidths } from '../../../shared/ui/entity-card/card-tabs-width.js';
import { useElementWidth } from '../../../shared/ui/use-element-width.js';
import { useProjectDetail } from '../api/projects-api.js';
import { PROJECT_DEFAULT_GROUPS, PROJECT_TAB_IDS, type ProjectTabId } from '../lib/project-tabs.js';
import { ProjectAboutPanel } from './project-about-panel.js';
import { ProjectHeaderActions } from './project-action-bar.js';
import { ProjectCardSkeleton } from './project-card-skeleton.js';
import { ProjectChannelTab } from './project-channel-tab.js';
import { ProjectHistoryTab } from './project-history-tab.js';
import { ProjectMembersTab } from './project-members-tab.js';
import { PROJECT_TAB_DEFS, ProjectTabsTrailing } from './project-tab-strip.js';
import { ProjectTasksTab } from './project-tasks-tab.js';
import { StructureTab } from '../structure/components/structure-tab.js';
import { isProjectParticipant } from './project-chat.js';

/**
 * Карточка проекта (#52, ADR-0009; раскладка — вердикт владельца 10.11.2026,
 * #735/#746): вся карточка — полотно областей вкладок. Статичной левой
 * панели «О проекте» и нижнего бара больше нет: «О проекте» — обычная
 * вкладка после «Задач»; кнопки правки/статусов — в шапке слева рядом с
 * названием (`ProjectHeaderActions`), кнопка раскладки —
 * `SquareSplitHorizontal/Combine` в правом слоте полосы вкладок (#1199).
 * Области (1–2), порядок, DnD и ширины — общий движок `CardTabAreas`;
 * «Структура» — системный первый дефолт, личный порядок перекрывает.
 * Вкладки монтируются при первом показе и живут скрытыми (`inert`):
 * прокрутка, фильтры и черновик чата не теряются.
 */
export function ProjectCard({
  projectId,
  renderKbTab,
}: {
  projectId: string;
  /** Слот вкладки «База знаний» проекта (композируется в `card-stack-host.tsx`, I6). */
  renderKbTab?: (projectId: string) => ReactNode;
}) {
  const { data: project, isLoading } = useProjectDetail(projectId);
  const participant = project ? isProjectParticipant(project) : false;
  const { data: conversation } = useProjectConversation(projectId, participant);
  const activeModules = useAuthStore((s) => s.user?.modules);
  const showKbTab = kbAvailableForModules(activeModules) && Boolean(renderKbTab);
  const availableTabIds = useMemo(
    () => (showKbTab ? PROJECT_TAB_IDS : PROJECT_TAB_IDS.filter((id) => id !== 'kb')),
    [showKbTab],
  );
  const defaultGroups = useMemo(
    () =>
      showKbTab
        ? PROJECT_DEFAULT_GROUPS
        : PROJECT_DEFAULT_GROUPS.map((group) => group.filter((id) => id !== 'kb')),
    [showKbTab],
  );
  const rowRef = useRef<HTMLDivElement>(null);
  const rowWidth = useElementWidth(rowRef);
  const cardTabs = useCardTabs({
    kind: 'project',
    stableTabs: availableTabIds,
    defaultActive: 'structure',
    defaultGroups,
  });
  const { state } = cardTabs;
  const visible = new Set(cardTabs.visibleTabs);
  const tabDefs: CardTabDef[] = PROJECT_TAB_DEFS.filter(
    (tab) => availableTabIds.includes(tab.id as ProjectTabId) && visible.has(tab.id),
  ).map((tab) =>
    tab.id === 'channel' && conversation?.unreadCount
      ? { ...tab, badge: conversation.unreadCount }
      : tab,
  );

  const channelActive = state.groups.some((group) => group.active === 'channel');
  const panelRequested = cardTabs.panelOpen && channelActive && Boolean(conversation);
  const solved = useMemo(
    () =>
      solveCardWidths({
        rowWidth,
        groups: state.groups.map((group, index) => ({
          id: group.id,
          isChat: group.tabs.includes('channel'),
          prefW: cardTabs.widths.groups?.[index],
        })),
        panelOpen: panelRequested,
        panelW: 300,
      }),
    [cardTabs.widths.groups, panelRequested, rowWidth, state.groups],
  );

  if (isLoading || !project) {
    return <ProjectCardSkeleton />;
  }

  const conversationId = conversation?.id ?? null;

  const panel = (tabId: string): ReactNode => {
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
  };

  return (
    <div ref={rowRef} className="flex h-full min-w-0">
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <CardTabAreas
          label={ui.projects.tabsLabel}
          tabs={tabDefs}
          state={state}
          onStateChange={cardTabs.setState}
          onSplitTab={cardTabs.splitIntoTwo}
          renderPanel={panel}
          groupW={solved.groupW}
          collapsedGroupId={solved.collapsedGroupId}
          onGroupWidthsChange={cardTabs.setGroupWidths}
          groupMin={(group) =>
            group.tabs.includes('channel') ? (solved.panelRendered ? 280 : 420) : 280
          }
          onHideTab={cardTabs.toggleHidden}
          canHideTab={(id) => availableTabIds.includes(id as ProjectTabId)}
          trailing={(group) =>
            group.id === state.groups[0]?.id ? (
              <ProjectTabsTrailing
                visible={cardTabs.visibleTabs}
                availableIds={availableTabIds}
                onToggle={cardTabs.toggleHidden}
              />
            ) : null
          }
          actions={(group, active) =>
            active?.id === 'channel' && conversationId ? (
              <ChatPanelToggle
                open={cardTabs.panelOpen}
                onToggle={() => cardTabs.setPanelOpen(!cardTabs.panelOpen)}
              />
            ) : null
          }
          hintText={panelRequested && !solved.panelRendered ? PANEL_HIDDEN_HINT : undefined}
          layoutButton={
            <CardLayoutButton
              groupCount={state.groups.length}
              onSplit={() =>
                cardTabs.splitIntoTwo(
                  splitActiveTab(state),
                  solved.groupW.reduce((sum, width) => sum + width, 0),
                )
              }
              onMerge={() => cardTabs.setState(mergeAllGroups(state))}
            />
          }
          className="bg-card"
        />
      </div>

      {conversation ? (
        <ChatSidePanel
          conversationId={conversation.id}
          conversation={conversation}
          open={solved.panelRendered}
          onClose={() => cardTabs.setPanelOpen(false)}
          title={ui.chat.aboutProject}
          headerClass="h-10"
          widthPx={CARD_TAB_WIDTH.panelW}
        />
      ) : null}

      {/* Действия проекта (✎ и ⋯) — рядом с названием слева (#1199);
          кнопка разделения вкладок перенесена на полосу вкладок. */}
      <CardHeaderActionsPortal>
        <ProjectHeaderActions project={project} />
      </CardHeaderActionsPortal>
    </div>
  );
}
