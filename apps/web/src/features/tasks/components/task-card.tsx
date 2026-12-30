import { useEffect, useMemo, useRef, useState } from 'react';
import { ErrorCode, errorMessages } from '@nodus/contracts';

import { ApiError } from '../../../shared/api-client.js';
import { useReadEntityNotifications } from '../../../shared/api/read-entity-notifications.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { useTaskConversation } from '../../../shared/chat/chat-queries.js';
import { ViewerHostProvider } from '../../../shared/files/viewer-host.js';
import { CardBranchSlot } from '../../../shared/ui/entity-card/card-branch-slot.js';
import { CARD_TAB_WIDTH, solveCardWidths } from '../../../shared/ui/entity-card/card-tabs-width.js';
import { useCardActionBarWidth } from '../../../shared/ui/entity-card/use-action-bar-width.js';
import { useCardTabs } from '../../../shared/ui/entity-card/use-card-tabs.js';
import { usePanelExpanded } from '../../../shared/lib/panel-expanded.js';
import { useElementWidth } from '../../../shared/ui/use-element-width.js';
import { useTaskDetail, useTaskRelations } from '../api/tasks-api.js';
import { useBranchWidth } from '../lib/use-branch-width.js';
import { useTaskBranchNav } from '../lib/use-task-branch-nav.js';
import { useTaskCardLayout } from '../lib/task-card-type-layout.js';
import { fileTabId } from '../lib/task-tabs.js';
import { useCloseRemovedTaskAttachmentTabs, useTaskTabs } from '../lib/use-task-tabs.js';
import { TaskBranchDrawer } from './task-branch-drawer.js';
import { TaskCardDesktopBody } from './task-card-desktop-body.js';
import { useTaskCardSourceTabs } from './task-card-side-tabs.js';
import { TaskCardSkeleton } from './task-card-skeleton.js';
import { MobileTaskCard } from './mobile-task-card.js';
import { useTaskChatPanel } from './use-task-chat-panel.js';
import { useMarkTaskViewed } from '../api/mark-task-viewed.js';
// Побочный эффект: регистрация превью ссылки на задачу в чате (#645).
import './task-link-preview.js';

/** Панель «О задаче» — 360 px; не сжимается, при нехватке временно скрыта. */
const ABOUT_W = 360;

/**
 * Карточка задачи (редизайн 04.11.2026; области вкладок — #746): слева
 * навигатор ветки и панель данных, справа — ОБЛАСТИ вкладок (1–2): «Чат»
 * и файлы. Ширины решает solver: чат — буфер, данные 340→320, вторая
 * область и «О задаче» временно уступают, при расширении всё возвращается.
 * Панель данных можно тянуть (min 320), порядок/области/ширины — личные
 * (#745). Левый `CardBranchSlot` смонтирован постоянно на десктопе (#1879):
 * при быстром переключении подзадач ветка не закрывается и не мигает даже
 * во время подгрузки новой задачи.
 */
export function TaskCard({ taskId }: { taskId: string }) {
  const isMobile = useIsMobile();
  const { data: task, isLoading, error } = useTaskDetail(taskId);
  // Потеря доступа или удаление уже открытой задачи (#1910): при 403/404 от
  // фонового перечитывания React Query сохраняет прежний `task` в кэше —
  // сразу скрываем тело карточки и показываем экран недоступности без F5,
  // сохраняя панель ветки для навигации «Назад» (#1879).
  const isNotFound = error instanceof ApiError && (error.status === 404 || error.status === 403);
  const { data: relationsPage } = useTaskRelations(taskId);
  useReadEntityNotifications('task', taskId);
  useMarkTaskViewed(taskId);
  const { data: conversation } = useTaskConversation(taskId);
  const { tabs, openFile, closeFile, activateTab } = useTaskTabs(taskId);
  useCloseRemovedTaskAttachmentTabs(task, closeFile);
  const branchNav = useTaskBranchNav(taskId);

  const { relatedTasks, tabHost, sourceTabs, stableTabs } = useTaskCardSourceTabs({
    taskId,
    task,
    relations: relationsPage?.items,
  });
  const rowRef = useRef<HTMLDivElement>(null);
  const branchRef = useRef<HTMLDivElement>(null);
  const dataRef = useRef<HTMLDivElement>(null);
  const noChatRef = useRef<HTMLDivElement>(null);
  const rowWidth = useElementWidth(rowRef);
  const panelExpanded = usePanelExpanded();
  // Переходы ширины колонок включаем ТОЛЬКО после завершения FLIP-раскрытия
  // слайдера и первого измерения ряда: во время раскрытия любой CSS transition
  // ширины вызывает покадровый layout + ResizeObserver в CardTabAreas и рвёт
  // конец FLIP на рывки.
  const animateWidth = panelExpanded && rowWidth > 0;
  const branch = useBranchWidth({ rowRef, branchRef, chatRef: noChatRef });
  const [dataDragging, setDataDragging] = useState(false);
  const cardTabs = useCardTabs({
    kind: 'task',
    stableTabs,
    fileTabs: tabs.files.map((file) => fileTabId(file.fileId)),
    defaultActive: 'chat',
    requestedActive: tabs.active,
  });
  const { state } = cardTabs;
  const chatActive = state.groups.some((group) => group.active === 'chat');
  const taskPanel = useTaskChatPanel(taskId, conversation?.id ?? null, chatActive, cardTabs);
  // Состав карточки по типу (#432, Р7) — вычисляем до замеров ширины, чтобы
  // базовая авто-ширина учитывала отступ `pl-16` под кнопку навигатора ветки (#2067).
  const layout = useTaskCardLayout(isNotFound ? null : (task ?? null));
  const showChat = layout.blockVisible('chat');
  const showBranch = layout.blockVisible('subtasks') || layout.blockVisible('relations');
  const openChat = showChat ? () => activateTab('chat') : undefined;

  const {
    actionBarRef,
    dataPref,
    dataMin,
    minWidth,
    compact: actionBarCompact,
  } = useCardActionBarWidth({
    enabled: !isMobile,
    rowWidth,
    userWidth: cardTabs.widths.data,
    paused: dataDragging,
    inlineFieldsGutter: showBranch,
  });
  const [aboutMounted, setAboutMounted] = useState(taskPanel.requested);
  // panelOpen может прийти с сервера/другого устройства уже после маунта, а поиск
  // открывается лупой поверх закрытой панели: держим колонку смонтированной.
  useEffect(() => {
    if (taskPanel.requested) setAboutMounted(true);
  }, [taskPanel.requested]);
  const closeAbout = taskPanel.close;

  // Ветка — первая уступка: при нехватке ширины сжимаем левую колонку до `minWidth`
  // (`floor`, включает компактный режим нижнего бара) и саму ветку до `CARD_TAB_WIDTH.branchW`,
  // чтобы на 1024×768 ветка реально открывалась; если даже так не влезает — временно
  // скрыта и в полосе вкладок показывается подсказка (#1266, #1968).
  const minBranchW = Math.min(branch.branchW, CARD_TAB_WIDTH.branchW);
  const availableForBranch = rowWidth - minWidth - CARD_TAB_WIDTH.chatMin;
  const branchRendered = branchNav.branchOpen && availableForBranch >= minBranchW;
  const effectiveBranchW = branchRendered
    ? Math.min(branch.branchW, Math.max(minBranchW, Math.floor(rowWidth / 2)), availableForBranch)
    : 0;
  const effectiveDataMin = branchRendered ? minWidth : dataMin;

  const solved = useMemo(
    () =>
      solveCardWidths({
        rowWidth: Math.max(0, rowWidth - effectiveBranchW),
        dataEnabled: true,
        dataPref,
        dataMin: effectiveDataMin,
        panelOpen: taskPanel.requested,
        panelW: ABOUT_W,
        groups: state.groups.map((group, index) => ({
          id: group.id,
          isChat: group.tabs.includes('chat'),
          prefW: cardTabs.widths.groups?.[index],
        })),
      }),
    [
      taskPanel.requested,
      cardTabs.widths.groups,
      dataPref,
      effectiveBranchW,
      effectiveDataMin,
      rowWidth,
      state.groups,
    ],
  );
  const dataW = solved.dataW || 340;
  const dataMax = Math.max(
    minWidth,
    rowWidth - effectiveBranchW - (solved.panelRendered ? ABOUT_W : 0) - 280,
  );

  // Мобильная одноколоночная раскладка карточки задачи (< 768px, #1283).
  if (isMobile) {
    if (isNotFound) {
      return (
        <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">
          {errorMessages[ErrorCode.NOT_FOUND]}
        </div>
      );
    }
    if (isLoading || !task) {
      return <TaskCardSkeleton dataW={dataW} />;
    }
    return (
      <MobileTaskCard
        key={task.id}
        task={task}
        taskId={taskId}
        rootId={branchNav.rootId}
        layout={layout}
        showChat={showChat}
        showBranch={showBranch}
        canBack={branchNav.history.length > 0}
        onNavigateInCard={branchNav.navigateInCard}
        onNavigateBack={branchNav.navigateBack}
        onResetRoot={branchNav.resetRoot}
        tabHost={tabHost}
        sourceTabs={sourceTabs}
        relatedTasks={relatedTasks ?? []}
        tabs={tabs}
        conversation={conversation}
        cardTabsState={state}
        collapsedGroupId={solved.collapsedGroupId}
        rowWidth={rowWidth}
        onCardTabsStateChange={cardTabs.setState}
        onSplitTab={cardTabs.splitIntoTwo}
        onGroupWidthsChange={cardTabs.setGroupWidths}
        onActivateTab={activateTab}
        onOpenFile={openFile}
        onCloseFile={closeFile}
        onAddCustomTab={cardTabs.addCustomTab}
        onRemoveCustomTab={cardTabs.removeCustomTab}
      />
    );
  }

  return (
    <ViewerHostProvider open={openFile}>
      <div className="flex h-full min-w-0">
        <div
          ref={rowRef}
          data-task-card-surface=""
          className="relative flex min-h-0 min-w-0 flex-1"
        >
          <CardBranchSlot
            branchRef={branchRef}
            open={branchRendered}
            width={branchRendered ? effectiveBranchW : branch.branchW}
            dragging={branch.dragging}
            mounted={branchNav.branchMounted}
            animate={animateWidth}
          >
            <TaskBranchDrawer
              rootId={branchNav.rootId}
              currentId={taskId}
              currentTask={task && task.id === taskId && !isNotFound ? task : undefined}
              canBack={branchNav.history.length > 0}
              activeTab={branchNav.activeTab}
              onTabChange={branchNav.setActiveTab}
              onBack={branchNav.navigateBack}
              onNavigate={branchNav.navigateInCard}
              onResetRoot={branchNav.resetRoot}
              onClose={branchNav.closeBranch}
            />
          </CardBranchSlot>

          {isNotFound ? (
            <div className="flex h-full min-w-0 flex-1 items-center justify-center p-6 text-center text-sm text-muted-foreground">
              {errorMessages[ErrorCode.NOT_FOUND]}
            </div>
          ) : isLoading || !task ? (
            <div className="h-full min-w-0 flex-1">
              <TaskCardSkeleton dataW={dataW} />
            </div>
          ) : (
            <TaskCardDesktopBody
              task={task}
              layout={layout}
              dataRef={dataRef}
              dataW={dataW}
              minWidth={minWidth}
              dataMax={dataMax}
              dataDragging={dataDragging}
              animateWidth={animateWidth}
              branchRendered={branchRendered}
              showBranch={showBranch}
              branchOpen={branchNav.branchOpen}
              actionBarRef={actionBarRef}
              actionBarCompact={actionBarCompact}
              onBranchDividerDown={(event) =>
                branch.onDividerDown(event, { floor: 280, widthFor: (w) => w })
              }
              onBranchDividerReset={branch.onDividerReset}
              onNavigateInCard={(id) => branchNav.navigateInCard(id, { tab: 'subtasks' })}
              onOpenRelated={(id) => branchNav.navigateInCard(id, { tab: 'relations' })}
              onReparented={() => branchNav.resetRoot(taskId)}
              onToggleBranch={branchNav.toggleBranch}
              onDataWidthCommit={cardTabs.setDataWidth}
              onDataWidthReset={() => cardTabs.setDataWidth(undefined)}
              onDataDraggingChange={setDataDragging}
              tabHost={tabHost}
              sourceTabs={sourceTabs}
              relatedTasks={relatedTasks ?? []}
              tabs={tabs}
              conversation={conversation}
              aboutOpen={taskPanel.aboutOpen}
              searchOpen={taskPanel.searchOpen}
              panelRequested={taskPanel.requested}
              panelView={taskPanel.view}
              aboutMounted={aboutMounted}
              aboutWidth={ABOUT_W}
              aboutRendered={solved.panelRendered}
              state={state}
              groupW={solved.groupW}
              collapsedGroupId={solved.collapsedGroupId}
              onStateChange={cardTabs.setState}
              onSplitTab={cardTabs.splitIntoTwo}
              onGroupWidthsChange={cardTabs.setGroupWidths}
              onActivateTab={activateTab}
              onCloseFile={closeFile}
              onAddCustomTab={cardTabs.addCustomTab}
              onRemoveCustomTab={cardTabs.removeCustomTab}
              onToggleAbout={() => {
                setAboutMounted(true);
                taskPanel.toggleAbout();
              }}
              onOpenSearch={() => {
                setAboutMounted(true);
                taskPanel.openSearch();
              }}
              onSearchBack={taskPanel.backFromSearch}
              onCloseAbout={closeAbout}
              openChat={openChat}
            />
          )}
        </div>
      </div>
    </ViewerHostProvider>
  );
}
