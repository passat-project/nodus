import { useMemo, useRef, useState, type ReactNode } from 'react';
import { isPersonalTabId, isPinnedTabId, ui } from '@nodus/contracts';

import { MobileProjectCard } from './mobile-project-card.js';
import { CardHeaderActionsPortal } from '../../../app/shell/card-header-actions.js';
import { kbAvailableForModules } from '../../../shared/api/kb-available.js';
import { reportsAvailableForModules } from '../../../shared/api/reports-available.js';
import { useReadEntityNotifications } from '../../../shared/api/read-entity-notifications.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { CardAddTabDialog } from '../../../shared/card-tabs/card-add-tab-dialog.js';
import { CardSourceTabBody } from '../../../shared/card-tabs/card-source-tab-body.js';
import type { CardTabHostContext } from '../../../shared/card-tabs/card-tabs-model.js';
import { useCardSourceTabs } from '../../../shared/card-tabs/use-card-source-tabs.js';
import { useProjectConversation } from '../../../shared/chat/chat-queries.js';
import { useProjectChatConversation } from '../../../shared/chat/project-space-queries.js';
import { ChatSidePanel, ChatPanelToggle } from '../../../shared/chat/chat-side-panel.js';
import { useProjectSavedViews } from '../../../shared/views/list-ext/saved-views-api.js';
import { CardLayoutButton } from '../../../shared/ui/entity-card/card-layout-button.js';
import { CardTabAreas } from '../../../shared/ui/entity-card/card-tab-areas.js';
import type { CardTabDef } from '../../../shared/ui/entity-card/card-tab-strip.js';
import { PANEL_HIDDEN_HINT } from '../../../shared/ui/entity-card/card-width-hint.js';
import {
  mergeAllGroups,
  splitActiveTab,
  toggleTabInGroup,
} from '../../../shared/ui/entity-card/card-tabs-actions.js';
import { useCardTabs } from '../../../shared/ui/entity-card/use-card-tabs.js';
import { CARD_TAB_WIDTH, solveCardWidths } from '../../../shared/ui/entity-card/card-tabs-width.js';
import { useElementWidth } from '../../../shared/ui/use-element-width.js';
import { useProjectDetail } from '../api/projects-api.js';
import {
  PROJECT_DEFAULT_GROUPS,
  PROJECT_TAB_IDS,
  isProjectViewTabId,
  savedViewIdOfTab,
  type ProjectTabId,
} from '../lib/project-tabs.js';
import { ProjectAddListTabDialog } from './project-add-list-tab-dialog.js';
import { ProjectHeaderActions } from './project-action-bar.js';
import { ProjectBuiltinTab } from './project-builtin-tab.js';
import { sideOfTab, stableTabsOf } from './project-card-helpers.js';
import { ProjectCardSkeleton } from './project-card-skeleton.js';
import { PROJECT_TAB_DEFS, ProjectTabsTrailing, projectViewTabDefs } from './project-tab-strip.js';
import { ProjectViewTab } from './project-view-tab.js';
import { isProjectParticipant } from './project-chat.js';
import { useMarkProjectViewed } from '../api/mark-project-viewed.js';

/**
 * Карточка проекта (#52, ADR-0009; раскладка — вердикт владельца 10.11.2026,
 * #735/#746, #856): полотно областей вкладок (`CardTabAreas`), тихие правка и
 * меню «⋯» (включая системный архив) в шапке (`ProjectHeaderActions`), а
 * управление маршрутом и действиями — через кликабельное поле «Статус» во
 * вкладке «О проекте» (`ProjectRouteDialog`: локальная схема сверху, родные
 * кнопки переходов и молния действий снизу). Нижней полосы кнопок нет — вся
 * высота карточки отдана вкладкам. «О проекте» — обычная вкладка после
 * «Задач», кнопка раскладки — `SquareSplitHorizontal/Combine` в правом слоте
 * полосы вкладок (#1199).
 * Области (1–2), порядок, DnD и ширины — общий движок `CardTabAreas`;
 * «Структура» — системный первый дефолт, личный порядок перекрывает.
 * Вкладки монтируются при первом показе и живут скрытыми (`inert`):
 * прокрутка, фильтры и черновик чата не теряются.
 * #435: вкладки-списки — динамические (GET /views?projectId=, «+» → «Список…»),
 * ленивый рендер `panel()` как у системных.
 */
export function ProjectCard({
  projectId,
  renderKbTab,
}: {
  projectId: string;
  /** Слот вкладки «База знаний» проекта (композируется в `card-stack-host.tsx`, I6). */
  renderKbTab?: (projectId: string) => ReactNode;
}) {
  const isMobile = useIsMobile();
  const { data: project, isLoading } = useProjectDetail(projectId);
  useReadEntityNotifications('project', projectId);
  useMarkProjectViewed(projectId);
  const participant = project ? isProjectParticipant(project) : false;
  const { data: conversation } = useProjectConversation(projectId, participant);
  const { data: generalChat } = useProjectChatConversation(projectId, participant);
  const savedViews = useProjectSavedViews(projectId);
  // Окно «Новый список» открыто из «+» этой области (#1076): созданный
  // список встаёт в неё, а не всегда в первую.
  const [addListGroup, setAddListGroup] = useState<string | null>(null);
  const [addRegistryGroup, setAddRegistryGroup] = useState<string | null>(null);
  const [addReportGroup, setAddReportGroup] = useState<string | null>(null);
  const [placement, setPlacement] = useState<{ groupId: string; tabId: string } | null>(null);
  const activeModules = useAuthStore((s) => s.user?.modules);
  const showKbTab = kbAvailableForModules(activeModules) && Boolean(renderKbTab);
  const showReportsTab = reportsAvailableForModules(activeModules);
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
  const tabHost: CardTabHostContext = useMemo(
    () => ({ hostKind: 'project', recordId: projectId, projectId }),
    [projectId],
  );
  const sourceTabs = useCardSourceTabs({ host: tabHost, defaultTabs: project?.defaultTabs });
  const viewTabs = useMemo(() => savedViews.data ?? [], [savedViews.data]);
  const stableTabs = useMemo(
    () => stableTabsOf(availableTabIds, viewTabs, sourceTabs.pinnedIds, sourceTabs.personalIds),
    [availableTabIds, sourceTabs.personalIds, sourceTabs.pinnedIds, viewTabs],
  );
  const cardTabs = useCardTabs({
    kind: 'project',
    stableTabs,
    defaultActive: 'structure',
    defaultGroups,
  });
  const { state } = cardTabs;
  // Вкладка нового списка появилась (refetch видов) не в той области —
  // переносим в область своего «+» (derive-during-render: один раз).
  if (placement && stableTabs.includes(placement.tabId)) {
    const holder = state.groups.find((group) => group.tabs.includes(placement.tabId));
    if (holder) {
      setPlacement(null);
      if (holder.id !== placement.groupId && state.groups.some((g) => g.id === placement.groupId)) {
        cardTabs.toggleInGroup(placement.groupId, placement.tabId);
      }
    }
  }
  const visible = new Set(cardTabs.visibleTabs);
  const viewsById = useMemo(() => new Map(viewTabs.map((view) => [view.id, view])), [viewTabs]);
  const tabDefs: CardTabDef[] = [
    ...PROJECT_TAB_DEFS.filter(
      (tab) => availableTabIds.includes(tab.id as ProjectTabId) && visible.has(tab.id),
    ).map((tab) => {
      if (tab.id === 'channel' && conversation?.unread) {
        return { ...tab, unread: conversation.unread };
      }
      if (tab.id === 'chat' && generalChat?.unread) {
        return { ...tab, unread: generalChat.unread };
      }
      return tab;
    }),
    ...projectViewTabDefs(viewTabs).filter((tab) => visible.has(tab.id)),
    ...sourceTabs.tabDefs.filter((tab) => visible.has(tab.id)),
  ];

  const chatActive = state.groups.some((group) => group.active === 'chat');
  const channelActive = state.groups.some((group) => group.active === 'channel');
  // Сплит-правило Р7: если в областях открыты и «Чат», и «Канал», панель следует за
  // активной вкладкой с приоритетом «Чат» (иначе за той, что открыта).
  const activePanelConversation =
    chatActive && generalChat ? generalChat : channelActive && conversation ? conversation : null;
  const panelRequested = cardTabs.panelOpen && Boolean(activePanelConversation);
  const solved = useMemo(
    () =>
      solveCardWidths({
        rowWidth,
        groups: state.groups.map((group, index) => ({
          id: group.id,
          isChat: group.tabs.includes('channel') || group.tabs.includes('chat'),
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
  const chatConversationId = generalChat?.id ?? null;

  const panel = (tabId: string): ReactNode => {
    const sourceEntry = sourceTabs.byRuntimeId.get(tabId);
    if (sourceEntry) {
      return <CardSourceTabBody tab={sourceEntry.tab} host={tabHost} />;
    }
    if (isProjectViewTabId(tabId)) {
      const view = viewsById.get(savedViewIdOfTab(tabId) ?? '');
      return view ? (
        <ProjectViewTab projectId={project.id} view={view} canManage={project.access.canManage} />
      ) : null;
    }
    return (
      <ProjectBuiltinTab
        tabId={tabId as ProjectTabId}
        project={project}
        conversationId={conversationId}
        chatConversationId={chatConversationId}
        renderKbTab={renderKbTab}
      />
    );
  };

  if (isMobile) {
    return (
      <MobileProjectCard
        key={project.id}
        project={project}
        tabDefs={tabDefs}
        initialTab={state.groups[0]?.active}
        conversation={conversation}
        renderPanel={panel}
      />
    );
  }

  return (
    <div className="flex h-full min-w-0 flex-col">
      <div ref={rowRef} className="flex min-h-0 min-w-0 flex-1">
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
              group.tabs.includes('channel') || group.tabs.includes('chat')
                ? solved.panelRendered
                  ? 280
                  : 420
                : 280
            }
            onCloseTab={(tabId) => {
              if (isPersonalTabId(tabId)) cardTabs.removeCustomTab(tabId);
            }}
            onHideTab={cardTabs.toggleHidden}
            canHideTab={(id) =>
              !isPinnedTabId(id) &&
              !isPersonalTabId(id) &&
              (isProjectViewTabId(id) || availableTabIds.includes(id as ProjectTabId))
            }
            trailing={(group) => (
              <ProjectTabsTrailing
                groupTabs={group.tabs}
                sideOf={(tabId) => sideOfTab(state, group.id, tabId)}
                canToggle={(tabId) =>
                  toggleTabInGroup(state, cardTabs.hidden, group.id, tabId) !== null
                }
                viewTabs={viewTabs}
                availableIds={availableTabIds}
                onToggle={(tabId) => cardTabs.toggleInGroup(group.id, tabId)}
                onAddList={() => setAddListGroup(group.id)}
                onAddRegistry={() => setAddRegistryGroup(group.id)}
                onAddReport={showReportsTab ? () => setAddReportGroup(group.id) : undefined}
              />
            )}
            actions={(group, active) =>
              (active?.id === 'channel' && conversationId) ||
              (active?.id === 'chat' && chatConversationId) ? (
                <ChatPanelToggle
                  open={cardTabs.panelOpen}
                  onToggle={() => cardTabs.setPanelOpen(!cardTabs.panelOpen)}
                />
              ) : null
            }
            hintText={
              !isMobile && panelRequested && !solved.panelRendered ? PANEL_HIDDEN_HINT : undefined
            }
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

        {activePanelConversation ? (
          <ChatSidePanel
            conversationId={activePanelConversation.id}
            conversation={activePanelConversation}
            open={isMobile ? panelRequested : solved.panelRendered}
            onClose={() => cardTabs.setPanelOpen(false)}
            title={ui.chat.aboutProject}
            headerClass="h-10"
            widthPx={CARD_TAB_WIDTH.panelW}
          />
        ) : null}
      </div>

      {addListGroup ? (
        <ProjectAddListTabDialog
          projectId={project.id}
          canManage={project.access.canManage}
          open
          onOpenChange={(open) => !open && setAddListGroup(null)}
          onSaved={(view) => {
            setPlacement({ groupId: addListGroup, tabId: `view:${view.id}` });
            void savedViews.refetch();
          }}
        />
      ) : null}

      {addRegistryGroup ? (
        <CardAddTabDialog
          open
          onOpenChange={(open) => !open && setAddRegistryGroup(null)}
          host={tabHost}
          currentCount={sourceTabs.customCount}
          onlySources={['registry']}
          onAdd={(tab) => cardTabs.addCustomTab(tab, addRegistryGroup)}
        />
      ) : null}

      {addReportGroup ? (
        <CardAddTabDialog
          open
          onOpenChange={(open) => !open && setAddReportGroup(null)}
          host={tabHost}
          currentCount={sourceTabs.customCount}
          onlySources={['report']}
          title={ui.cardSourceTabs.addReportTab}
          onAdd={(tab) => cardTabs.addCustomTab(tab, addReportGroup)}
        />
      ) : null}

      {/* Статус, бейдж архива и действия проекта (✎ и ⋯) — рядом с названием (#856, #1199). */}
      <CardHeaderActionsPortal>
        <ProjectHeaderActions project={project} />
      </CardHeaderActionsPortal>
    </div>
  );
}
