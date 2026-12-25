import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { isPersonalTabId, isPinnedTabId, ui } from '@nodus/contracts';

import { MobileProjectCard } from './mobile-project-card.js';
import { CardHeaderActionsPortal } from '../../../app/shell/card-header-actions.js';
import { kbAvailableForModules } from '../../../shared/api/kb-available.js';
import { reportsAvailableForModules } from '../../../shared/api/reports-available.js';
import { useReadEntityNotifications } from '../../../shared/api/read-entity-notifications.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { subscribeProjectFolderActivation } from '../../../shared/lib/card-bridge.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import type { CardTabHostContext } from '../../../shared/card-tabs/card-tabs-model.js';
import { useCardSourceTabs } from '../../../shared/card-tabs/use-card-source-tabs.js';
import { useProjectConversation } from '../../../shared/chat/chat-queries.js';
import { useProjectChatConversation } from '../../../shared/chat/project-space-queries.js';
import { ChatSidePanel, ChatPanelToggle } from '../../../shared/chat/chat-side-panel.js';
import { ChatSearchToggle, useChatPanelView } from '../../../shared/chat/chat-panel-toggle.js';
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
import { CARD_TAB_WIDTH } from '../../../shared/ui/entity-card/card-tabs-width.js';
import { useElementWidth } from '../../../shared/ui/use-element-width.js';
import { useProjectDetail } from '../api/projects-api.js';
import { isProjectViewTabId, type ProjectTabId } from '../lib/project-tabs.js';
import { ProjectHeaderActions } from './project-action-bar.js';
import { ProjectErrorState } from './project-error-state.js';
import {
  activateTabInState,
  buildProjectTabDefs,
  resolveProjectTabConfig,
  sideOfTab,
  stableTabsOf,
} from './project-card-helpers.js';
import { ProjectCardSkeleton } from './project-card-skeleton.js';
import { ProjectCardTabDialogs, renderProjectCardTabPanel } from './project-card-tab-dialogs.js';
import { ProjectTabsTrailing } from './project-tab-strip.js';
import { isProjectParticipant } from './project-chat.js';
import { useProjectCardChannelPanel } from './use-project-card-channel-panel.js';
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
  const { data: project, isLoading, isError, error, refetch } = useProjectDetail(projectId);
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
  const { availableTabIds, defaultGroups } = useMemo(
    () => resolveProjectTabConfig(showKbTab),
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
  const cardTabsRef = useRef(cardTabs);
  cardTabsRef.current = cardTabs;
  useEffect(
    () =>
      subscribeProjectFolderActivation(projectId, () => {
        const current = cardTabsRef.current;
        const next = activateTabInState(current.state, 'structure');
        if (next) {
          current.setState(next);
          return;
        }
        const firstGroup = current.state.groups[0];
        if (firstGroup && !current.state.groups.some((g) => g.tabs.includes('structure'))) {
          current.toggleInGroup(firstGroup.id, 'structure');
        }
      }),
    [projectId],
  );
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
  const viewsById = useMemo(() => new Map(viewTabs.map((view) => [view.id, view])), [viewTabs]);
  const tabDefs: CardTabDef[] = buildProjectTabDefs({
    availableTabIds,
    visibleTabs: cardTabs.visibleTabs,
    viewTabs,
    sourceTabDefs: sourceTabs.tabDefs,
    channelUnread: conversation?.unread,
    chatUnread: generalChat?.unread,
  });

  const chatActive = state.groups.some((group) => group.active === 'chat');
  const channelActive = state.groups.some((group) => group.active === 'channel');
  // Сплит-правило Р7: если в областях открыты и «Чат», и «Канал», панель следует за
  // активной вкладкой с приоритетом «Чат» (иначе за той, что открыта).
  const activePanelConversation =
    chatActive && generalChat ? generalChat : channelActive && conversation ? conversation : null;
  // Панель «О проекте» + поиск по беседе (#1846): состояние поверх `panelOpen`
  // (раскладка резервирует колонку и для standalone-поиска); смена проекта или
  // активной беседы сбрасывает поиск.
  const panelView = useChatPanelView({
    open: cardTabs.panelOpen,
    onOpenChange: cardTabs.setPanelOpen,
    resetKey: `${projectId}:${activePanelConversation?.id ?? ''}`,
  });
  const panelRequested = panelView.visible && Boolean(activePanelConversation);
  const setPanelOpen = useCallback(
    (open: boolean) => {
      if (!open) panelView.backFromSearch();
      cardTabs.setPanelOpen(open);
    },
    [cardTabs.setPanelOpen, panelView.backFromSearch],
  );
  const { solved, channelThreadId, panelInstantClose, handleChannelThreadChange, toggleCardPanel } =
    useProjectCardChannelPanel({
      rowWidth,
      groups: state.groups,
      prefWidths: cardTabs.widths.groups,
      panelRequested,
      panelOpen: panelView.open,
      setPanelOpen,
      isMobile,
    });

  function togglePanel() {
    if (panelView.view === 'search') {
      panelView.backFromSearch();
      if (!panelView.open) toggleCardPanel();
      return;
    }
    toggleCardPanel();
  }

  if (isError) {
    return (
      <ProjectErrorState
        error={error}
        fallbackMessage={ui.projects.loadError}
        onRetry={() => void refetch()}
      />
    );
  }
  if (isLoading || !project || project.id !== projectId) {
    return <ProjectCardSkeleton />;
  }

  const conversationId = conversation?.id ?? null;
  const chatConversationId = generalChat?.id ?? null;

  const panel = (tabId: string): ReactNode =>
    renderProjectCardTabPanel({
      tabId,
      project,
      tabHost,
      sourceByRuntimeId: sourceTabs.byRuntimeId,
      viewsById,
      conversationId,
      chatConversationId,
      channelThreadId,
      onChannelThreadChange: handleChannelThreadChange,
      renderKbTab,
    });

  if (isMobile) {
    return (
      <MobileProjectCard
        key={project.id}
        project={project}
        tabDefs={tabDefs}
        initialTab={state.groups[0]?.active}
        conversation={conversation}
        chatConversation={generalChat}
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
                <>
                  <ChatSearchToggle
                    active={panelView.view === 'search'}
                    onOpen={panelView.openSearch}
                  />
                  <ChatPanelToggle open={panelView.open} onToggle={togglePanel} />
                </>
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
            open={panelView.open && solved.panelRendered}
            onClose={panelView.close}
            title={ui.chat.aboutProject}
            headerClass="h-10"
            widthPx={CARD_TAB_WIDTH.panelW}
            view={solved.panelRendered ? panelView.view : 'files'}
            onSearchBack={panelView.backFromSearch}
            onOpenSearch={panelView.openSearch}
            instantClose={panelInstantClose}
          />
        ) : null}
      </div>

      <ProjectCardTabDialogs
        projectId={project.id}
        canManage={project.access.canManage}
        tabHost={tabHost}
        customCount={sourceTabs.customCount}
        addListGroup={addListGroup}
        addRegistryGroup={addRegistryGroup}
        addReportGroup={addReportGroup}
        onCloseList={() => setAddListGroup(null)}
        onCloseRegistry={() => setAddRegistryGroup(null)}
        onCloseReport={() => setAddReportGroup(null)}
        onSavedListView={(groupId, view) => {
          setPlacement({ groupId, tabId: `view:${view.id}` });
          void savedViews.refetch();
        }}
        onAddCustomTab={(tab, groupId) => cardTabs.addCustomTab(tab, groupId)}
      />

      {/* Статус, бейдж архива и действия проекта (✎ и ⋯) — рядом с названием (#856, #1199). */}
      <CardHeaderActionsPortal>
        <ProjectHeaderActions project={project} />
      </CardHeaderActionsPortal>
    </div>
  );
}
