import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ErrorCode, errorMessages } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { ApiError } from '../../../shared/api-client.js';
import { useReadEntityNotifications } from '../../../shared/api/read-entity-notifications.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import type {
  CardTabHostContext,
  CardTabRelatedTask,
} from '../../../shared/card-tabs/card-tabs-model.js';
import { useCardSourceTabs } from '../../../shared/card-tabs/use-card-source-tabs.js';
import { useTaskConversation } from '../../../shared/chat/chat-queries.js';
import { ViewerHostProvider } from '../../../shared/files/viewer-host.js';
import {
  CardBranchSlot,
  CardBranchSplitter,
} from '../../../shared/ui/entity-card/card-branch-slot.js';
import { CardDataSplitter } from '../../../shared/ui/entity-card/card-data-splitter.js';
import { CardLayoutButton } from '../../../shared/ui/entity-card/card-layout-button.js';
import { PANEL_HIDDEN_HINT } from '../../../shared/ui/entity-card/card-width-hint.js';
import {
  mergeAllGroups,
  splitActiveTab,
} from '../../../shared/ui/entity-card/card-tabs-actions.js';
import { CARD_TAB_WIDTH, solveCardWidths } from '../../../shared/ui/entity-card/card-tabs-width.js';
import {
  resolveAutoDataWidths,
  useActionBarWidth,
} from '../../../shared/ui/entity-card/use-action-bar-width.js';
import { useCardTabs } from '../../../shared/ui/entity-card/use-card-tabs.js';
import { usePanelExpanded } from '../../../shared/lib/panel-expanded.js';
import { DRAWER_WIDTH_TRANSITION } from '../../../shared/ui/panel/drawer-motion.js';
import { useElementWidth } from '../../../shared/ui/use-element-width.js';
import { useTaskDetail, useTaskRelations } from '../api/tasks-api.js';
import { useBranchWidth } from '../lib/use-branch-width.js';
import { useTaskBranchNav } from '../lib/use-task-branch-nav.js';
import { useTaskCardLayout } from '../lib/task-card-type-layout.js';
import { fileTabId, type TaskTabId } from '../lib/task-tabs.js';
import { useTaskTabs } from '../lib/use-task-tabs.js';
import { TaskAboutDrawer } from './task-about-drawer.js';
import { TaskBranchDrawer } from './task-branch-drawer.js';
import { TaskCardDataPanel } from './task-card-data-panel.js';
import { TaskCardSideTabs } from './task-card-side-tabs.js';
import { TaskCardSkeleton } from './task-card-skeleton.js';
import { MobileTaskCard } from './mobile-task-card.js';
// Побочный эффект: регистрация превью ссылки на задачу в чате (#645).
import './task-link-preview.js';

/** Стабильные вкладки задачи: «Чат» — постоянная; вложения динамические. */
const TASK_STABLE_TABS = ['chat'] as const;
/** Панель «О задаче» — 360 px; не сжимается, при нехватке временно скрыта. */
const ABOUT_W = 360;

/**
 * Карточка задачи (редизайн 04.11.2026; области вкладок — #746): слева
 * навигатор ветки и панель данных, справа — ОБЛАСТИ вкладок (1–2): «Чат»
 * и файлы. Ширины решает solver: чат — буфер, данные 340→320, вторая
 * область и «О задаче» временно уступают, при расширении всё возвращается.
 * Панель данных можно тянуть (min 320), порядок/области/ширины — личные
 * (#745). Файловые вкладки монтируются один раз и переезжают между
 * областями без ремаунта (зум/скролл живы).
 */
export function TaskCard({ taskId }: { taskId: string }) {
  const isMobile = useIsMobile();
  const { data: task, isLoading, error } = useTaskDetail(taskId);
  const { data: relationsPage } = useTaskRelations(taskId);
  useReadEntityNotifications('task', taskId);
  const { data: conversation } = useTaskConversation(taskId);
  const { tabs, openFile, closeFile, activateTab } = useTaskTabs(taskId);
  const {
    rootId,
    history,
    branchOpen,
    branchMounted,
    navigateInCard,
    navigateBack,
    closeBranch,
    toggleBranch,
  } = useTaskBranchNav(taskId);

  const relatedTasks: CardTabRelatedTask[] | undefined = useMemo(
    () =>
      relationsPage?.items.map((rel) => ({
        id: rel.task.id,
        number: rel.task.number,
        title: rel.task.title,
        relationKind: rel.kind,
        direction: rel.direction === 'out' ? 'outgoing' : 'incoming',
      })),
    [relationsPage],
  );
  const tabHost: CardTabHostContext = useMemo(
    () => ({
      hostKind: 'task',
      recordId: taskId,
      projectId: task?.project?.id ?? null,
      nodeId: task?.nodeId ?? null,
    }),
    [task?.nodeId, task?.project?.id, taskId],
  );
  const sourceTabs = useCardSourceTabs({
    host: tabHost,
    defaultTabs: task?.layout?.defaultTabs,
    relatedTasks,
  });
  const stableTabs = useMemo(
    () => [...TASK_STABLE_TABS, ...sourceTabs.runtimeIds],
    [sourceTabs.runtimeIds],
  );

  const rowRef = useRef<HTMLDivElement>(null);
  const branchRef = useRef<HTMLDivElement>(null);
  const dataRef = useRef<HTMLDivElement>(null);
  // Ветка больше не диктует ширину чата формулой: перегородка меняет только
  // свою колонку, остальное пересчитывает solver. Пустой ref — чтобы старая
  // механика не трогала ширину рабочей зоны.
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
  const fileTabs = tabs.files.map((file) => fileTabId(file.fileId));
  const cardTabs = useCardTabs({
    kind: 'task',
    stableTabs,
    fileTabs,
    defaultActive: 'chat',
    requestedActive: tabs.active,
  });
  const { state } = cardTabs;
  const hasUserDataWidth = cardTabs.widths.data !== undefined;
  const { ref: actionBarRef, requiredWidth: requiredActionW } = useActionBarWidth(
    !isMobile && !hasUserDataWidth,
  );
  const { dataPref, dataMin } = resolveAutoDataWidths({
    requiredActionW,
    rowWidth,
    userWidth: cardTabs.widths.data,
  });
  const aboutOpen = cardTabs.panelOpen;
  const [aboutMounted, setAboutMounted] = useState(cardTabs.panelOpen);
  // panelOpen может прийти с сервера/другого устройства уже после маунта:
  // держим панель смонтированной, иначе solver резервирует пустую колонку.
  useEffect(() => {
    if (aboutOpen) setAboutMounted(true);
  }, [aboutOpen]);
  const closeAbout = useCallback(() => cardTabs.setPanelOpen(false), [cardTabs]);

  // Ветка — первая уступка: не влезает вместе с данными и чатом — временно
  // скрыта (prefs не меняются), при расширении вернётся. Передаём в solver
  // целевую ширину (не живой ResizeObserver), чтобы CSS-анимация выезда не
  // вызывала покадровые пересчёты раскладки (#1266).
  const branchRendered =
    branchOpen &&
    rowWidth >=
      CARD_TAB_WIDTH.dataMin + CARD_TAB_WIDTH.chatMin + Math.min(branch.branchW, rowWidth / 2);
  const effectiveBranchW = branchRendered ? branch.branchW : 0;

  const solved = useMemo(
    () =>
      solveCardWidths({
        rowWidth: Math.max(0, rowWidth - effectiveBranchW),
        dataEnabled: true,
        dataPref,
        dataMin,
        panelOpen: aboutOpen,
        panelW: ABOUT_W,
        groups: state.groups.map((group, index) => ({
          id: group.id,
          isChat: group.tabs.includes('chat'),
          prefW: cardTabs.widths.groups?.[index],
        })),
      }),
    [
      aboutOpen,
      cardTabs.widths.groups,
      dataMin,
      dataPref,
      effectiveBranchW,
      rowWidth,
      state.groups,
    ],
  );
  const dataW = solved.dataW || 340;
  const dataMax = Math.max(
    320,
    rowWidth - effectiveBranchW - (solved.panelRendered ? ABOUT_W : 0) - 280,
  );

  // Состав карточки по типу (#432, Р7) — хук до ранних возвратов.
  const layout = useTaskCardLayout(task ?? null);

  // Задачи нет (удалена, сняли с участия, чужая ссылка): объяснение вместо
  // вечного скелетона.
  if (!task && error instanceof ApiError && error.status === 404) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">
        {errorMessages[ErrorCode.NOT_FOUND]}
      </div>
    );
  }
  if (isLoading || !task) {
    return <TaskCardSkeleton dataW={dataW} />;
  }

  const showChat = layout.blockVisible('chat');
  const showBranch = layout.blockVisible('subtasks') || layout.blockVisible('relations');

  // Мобильная одноколоночная раскладка карточки задачи (< 768px, #1283).
  if (isMobile) {
    return (
      <MobileTaskCard
        task={task}
        taskId={taskId}
        rootId={rootId}
        layout={layout}
        showChat={showChat}
        showBranch={showBranch}
        canBack={history.length > 0}
        onNavigateInCard={navigateInCard}
        onNavigateBack={navigateBack}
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
        onActivateTab={(tab: TaskTabId) => activateTab(tab)}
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
        <div ref={rowRef} className="relative flex min-h-0 min-w-0 flex-1">
          <CardBranchSlot
            branchRef={branchRef}
            open={branchRendered}
            width={branch.branchW}
            dragging={branch.dragging}
            mounted={branchMounted}
            animate={animateWidth}
          >
            <TaskBranchDrawer
              rootId={rootId}
              currentId={taskId}
              canBack={history.length > 0}
              onBack={navigateBack}
              onNavigate={navigateInCard}
              onClose={closeBranch}
            />
          </CardBranchSlot>

          <div
            ref={dataRef}
            className={cn(
              '@container relative flex min-h-0 shrink-0 flex-col border-r border-border',
              !dataDragging && animateWidth && DRAWER_WIDTH_TRANSITION,
            )}
            style={{ width: dataW, minWidth: CARD_TAB_WIDTH.dataMin }}
          >
            {branchRendered ? (
              <CardBranchSplitter
                onPointerDown={(event) =>
                  branch.onDividerDown(event, { floor: 280, widthFor: (w) => w })
                }
                onDoubleClick={branch.onDividerReset}
              />
            ) : null}
            <TaskCardDataPanel
              task={task}
              layout={layout}
              onOpenSubtask={navigateInCard}
              showBranch={showBranch}
              branchOpen={branchOpen}
              onToggleBranch={toggleBranch}
              actionBarRef={actionBarRef}
            />
            <CardDataSplitter
              dataRef={dataRef}
              dataW={dataW}
              max={dataMax}
              onCommit={cardTabs.setDataWidth}
              onReset={() => cardTabs.setDataWidth(undefined)}
              onDraggingChange={setDataDragging}
            />
          </div>

          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
            <TaskCardSideTabs
              task={task}
              host={tabHost}
              sourceTabs={sourceTabs}
              relatedTasks={relatedTasks ?? []}
              tabs={tabs}
              conversation={conversation}
              aboutOpen={aboutOpen}
              showAbout={showChat}
              state={state}
              groupW={solved.groupW}
              collapsedGroupId={solved.collapsedGroupId}
              onStateChange={cardTabs.setState}
              onSplitTab={cardTabs.splitIntoTwo}
              onGroupWidthsChange={cardTabs.setGroupWidths}
              groupMin={(group) =>
                group.tabs.includes('chat')
                  ? solved.panelRendered
                    ? CARD_TAB_WIDTH.chatMinWithPanel
                    : CARD_TAB_WIDTH.chatMin
                  : CARD_TAB_WIDTH.groupMin
              }
              hintText={aboutOpen && !solved.panelRendered ? PANEL_HIDDEN_HINT : undefined}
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
              onActivate={(tab: TaskTabId) => activateTab(tab)}
              onClose={closeFile}
              onAddCustomTab={cardTabs.addCustomTab}
              onRemoveCustomTab={cardTabs.removeCustomTab}
              onToggleAbout={() => {
                setAboutMounted(true);
                cardTabs.setPanelOpen(!cardTabs.panelOpen);
              }}
            />
          </div>

          <div
            aria-hidden={!solved.panelRendered}
            inert={!solved.panelRendered}
            className={cn(
              'h-full shrink-0 overflow-hidden',
              animateWidth && DRAWER_WIDTH_TRANSITION,
            )}
            style={{ width: solved.panelRendered ? ABOUT_W : 0 }}
          >
            <div className="h-full" style={{ width: ABOUT_W }}>
              {aboutMounted ? <TaskAboutDrawer task={task} onClose={closeAbout} /> : null}
            </div>
          </div>
        </div>
      </div>
    </ViewerHostProvider>
  );
}
