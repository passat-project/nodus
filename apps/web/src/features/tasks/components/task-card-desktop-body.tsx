import type { PointerEvent, RefObject } from 'react';
import type { ConversationListItem, TaskDetail } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import type {
  CardTabHostContext,
  CardTabRelatedTask,
} from '../../../shared/card-tabs/card-tabs-model.js';
import type { CardSourceTabsBundle } from '../../../shared/card-tabs/use-card-source-tabs.js';
import { CardBranchSplitter } from '../../../shared/ui/entity-card/card-branch-slot.js';
import { CardDataSplitter } from '../../../shared/ui/entity-card/card-data-splitter.js';
import { CardLayoutButton } from '../../../shared/ui/entity-card/card-layout-button.js';
import {
  BRANCH_HIDDEN_HINT,
  PANEL_HIDDEN_HINT,
} from '../../../shared/ui/entity-card/card-width-hint.js';
import {
  mergeAllGroups,
  splitActiveTab,
} from '../../../shared/ui/entity-card/card-tabs-actions.js';
import { CARD_TAB_WIDTH } from '../../../shared/ui/entity-card/card-tabs-width.js';
import type { CardTabsState } from '../../../shared/ui/entity-card/card-tabs-types.js';
import { DRAWER_WIDTH_TRANSITION } from '../../../shared/ui/panel/drawer-motion.js';
import type { useTaskCardLayout } from '../lib/task-card-type-layout.js';
import type { TaskTabId, TaskTabsState } from '../lib/task-tabs.js';
import { TaskAboutSlot } from './task-about-slot.js';
import { TaskCardDataPanel } from './task-card-data-panel.js';
import { TaskCardSideTabs } from './task-card-side-tabs.js';

/** Правая десктопная часть карточки задачи (панель данных, вкладки, «О задаче»).
 *  Отделена от `CardBranchSlot` (#1879): при переходе по подзадачам правые панели
 *  перемонтируются по `key={task.id}` (синхронно с приходом новых данных при
 *  `keepPreviousData`, сброс черновиков W16-06), а левая панель ветки остаётся
 *  смонтированной без закрытия и моргания. */
export interface TaskCardDesktopBodyProps {
  task: TaskDetail;
  layout: ReturnType<typeof useTaskCardLayout>;
  dataRef: RefObject<HTMLDivElement | null>;
  dataW: number;
  minWidth: number;
  dataMax: number;
  dataDragging: boolean;
  animateWidth: boolean;
  branchRendered: boolean;
  showBranch: boolean;
  branchOpen: boolean;
  actionBarRef: (node: HTMLDivElement | null) => void;
  actionBarCompact: boolean;
  onBranchDividerDown: (event: PointerEvent<HTMLDivElement>) => void;
  onBranchDividerReset: () => void;
  onNavigateInCard: (id: string) => void;
  onOpenRelated: (id: string) => void;
  onReparented: () => void;
  onToggleBranch: () => void;
  onDataWidthCommit: (width: number) => void;
  onDataWidthReset: () => void;
  onDataDraggingChange: (dragging: boolean) => void;
  tabHost: CardTabHostContext;
  sourceTabs: CardSourceTabsBundle;
  relatedTasks: readonly CardTabRelatedTask[];
  tabs: TaskTabsState;
  conversation?: ConversationListItem;
  aboutOpen: boolean;
  /** Открыт ли поиск по сообщениям беседы задачи (#1964). */
  searchOpen: boolean;
  /** Запрошена ли правая колонка (для «О задаче» или поиска). */
  panelRequested: boolean;
  /** Активный вид правой колонки (`files` = «О задаче», `search` = поиск). */
  panelView: 'files' | 'search';
  aboutMounted: boolean;
  aboutWidth: number;
  aboutRendered: boolean;
  state: CardTabsState;
  groupW: number[];
  collapsedGroupId: string | null;
  onStateChange: (next: CardTabsState) => void;
  onSplitTab: (next: CardTabsState, areaWidth: number) => void;
  onGroupWidthsChange: (widths: number[]) => void;
  onActivateTab: (tab: TaskTabId) => void;
  onCloseFile: (fileId: string) => void;
  onAddCustomTab: React.ComponentProps<typeof TaskCardSideTabs>['onAddCustomTab'];
  onRemoveCustomTab: React.ComponentProps<typeof TaskCardSideTabs>['onRemoveCustomTab'];
  onToggleAbout: () => void;
  /** Открыть поиск по сообщениям чата задачи (#1964). */
  onOpenSearch: () => void;
  /** Вернуться из поиска к панели «О задаче» (#1964). */
  onSearchBack: () => void;
  onCloseAbout: () => void;
  openChat?: () => void;
}

/** Отрисовывает панель реквизитов, правые вкладки и выдвижной блок «О задаче». */
export function TaskCardDesktopBody({
  task,
  layout,
  dataRef,
  dataW,
  minWidth,
  dataMax,
  dataDragging,
  animateWidth,
  branchRendered,
  showBranch,
  branchOpen,
  actionBarRef,
  actionBarCompact,
  onBranchDividerDown,
  onBranchDividerReset,
  onNavigateInCard,
  onOpenRelated,
  onReparented,
  onToggleBranch,
  onDataWidthCommit,
  onDataWidthReset,
  onDataDraggingChange,
  tabHost,
  sourceTabs,
  relatedTasks,
  tabs,
  conversation,
  aboutOpen,
  searchOpen,
  panelRequested,
  panelView,
  aboutMounted,
  aboutWidth,
  aboutRendered,
  state,
  groupW,
  collapsedGroupId,
  onStateChange,
  onSplitTab,
  onGroupWidthsChange,
  onActivateTab,
  onCloseFile,
  onAddCustomTab,
  onRemoveCustomTab,
  onToggleAbout,
  onOpenSearch,
  onSearchBack,
  onCloseAbout,
  openChat,
}: TaskCardDesktopBodyProps) {
  return (
    <>
      <div
        ref={dataRef}
        className={cn(
          '@container relative flex min-h-0 shrink-0 flex-col border-r border-border',
          !dataDragging && animateWidth && DRAWER_WIDTH_TRANSITION,
        )}
        style={{ width: dataW, minWidth }}
      >
        {branchRendered ? (
          <CardBranchSplitter
            onPointerDown={onBranchDividerDown}
            onDoubleClick={onBranchDividerReset}
          />
        ) : null}
        <TaskCardDataPanel
          key={task.id}
          task={task}
          layout={layout}
          onOpenSubtask={onNavigateInCard}
          onOpenRelated={onOpenRelated}
          onReparented={onReparented}
          showBranch={showBranch}
          branchOpen={branchOpen}
          branchRendered={branchRendered}
          onToggleBranch={onToggleBranch}
          onFileRemoved={onCloseFile}
          actionBarRef={actionBarRef}
          compact={actionBarCompact}
          onOpenChat={openChat}
        />
        <CardDataSplitter
          dataRef={dataRef}
          dataW={dataW}
          min={minWidth}
          max={dataMax}
          onCommit={onDataWidthCommit}
          onReset={onDataWidthReset}
          onDraggingChange={onDataDraggingChange}
        />
      </div>

      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <TaskCardSideTabs
          key={task.id}
          task={task}
          host={tabHost}
          sourceTabs={sourceTabs}
          relatedTasks={relatedTasks}
          tabs={tabs}
          conversation={conversation}
          aboutOpen={aboutOpen && !searchOpen}
          searchOpen={searchOpen}
          showAbout
          state={state}
          groupW={groupW}
          collapsedGroupId={collapsedGroupId}
          onStateChange={onStateChange}
          onSplitTab={onSplitTab}
          onGroupWidthsChange={onGroupWidthsChange}
          groupMin={(group) =>
            group.tabs.includes('chat')
              ? aboutRendered
                ? CARD_TAB_WIDTH.chatMinWithPanel
                : CARD_TAB_WIDTH.chatMin
              : CARD_TAB_WIDTH.groupMin
          }
          hintText={
            panelRequested && !aboutRendered
              ? PANEL_HIDDEN_HINT
              : branchOpen && !branchRendered
                ? BRANCH_HIDDEN_HINT
                : undefined
          }
          layoutButton={
            <CardLayoutButton
              groupCount={state.groups.length}
              onSplit={() =>
                onSplitTab(
                  splitActiveTab(state),
                  groupW.reduce((sum, width) => sum + width, 0),
                )
              }
              onMerge={() => onStateChange(mergeAllGroups(state))}
            />
          }
          onActivate={onActivateTab}
          onClose={onCloseFile}
          onAddCustomTab={onAddCustomTab}
          onRemoveCustomTab={onRemoveCustomTab}
          onToggleAbout={onToggleAbout}
          onOpenSearch={onOpenSearch}
        />
      </div>

      <TaskAboutSlot
        open={aboutRendered}
        mounted={aboutMounted}
        animateWidth={animateWidth}
        width={aboutWidth}
        task={task}
        conversationId={conversation?.id ?? null}
        view={panelView}
        overFiles={aboutOpen}
        onSearchBack={onSearchBack}
        onJumpToChat={openChat}
        onClose={onCloseAbout}
      />
    </>
  );
}
