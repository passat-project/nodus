import { useState } from 'react';
import { ui, type ConversationListItem, type TaskDetail } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import type {
  CardTabHostContext,
  CardTabRelatedTask,
} from '../../../shared/card-tabs/card-tabs-model.js';
import type { CardSourceTabsBundle } from '../../../shared/card-tabs/use-card-source-tabs.js';
import { ViewerHostProvider } from '../../../shared/files/viewer-host.js';
import type { CardTabsState } from '../../../shared/ui/entity-card/card-tabs-types.js';
import type { useTaskCardLayout } from '../lib/task-card-type-layout.js';
import type { TaskTabId, TaskTabsState } from '../lib/task-tabs.js';
import { TaskAboutDrawer } from './task-about-drawer.js';
import { TaskBranchDrawer } from './task-branch-drawer.js';
import { TaskCardDataPanel } from './task-card-data-panel.js';
import { TaskCardSideTabs } from './task-card-side-tabs.js';

type MobileTaskTab = 'details' | 'chat' | 'branch' | 'about';

export interface MobileTaskCardProps {
  /** Текущая задача. */
  task: TaskDetail;
  /** Идентификатор открытой задачи. */
  taskId: string;
  /** Идентификатор корневой задачи для навигации по ветке. */
  rootId: string;
  /** Вычисленный состав блоков карточки по типу задачи. */
  layout: ReturnType<typeof useTaskCardLayout>;
  /** Виден ли чат задачи. */
  showChat: boolean;
  /** Видна ли ветка подзадач/связей. */
  showBranch: boolean;
  /** История переходов внутри карточки. */
  canBack: boolean;
  /** Переход к другой задаче внутри этой же карточки. */
  onNavigateInCard: (nextId: string) => void;
  /** Шаг назад по истории ветки. */
  onNavigateBack: () => void;
  /** Хост-контекст вкладок карточки. */
  tabHost: CardTabHostContext;
  /** Динамические вкладки-источники задачи. */
  sourceTabs: CardSourceTabsBundle;
  /** Связанные задачи для вкладок. */
  relatedTasks: readonly CardTabRelatedTask[];
  /** Состояние файловых вкладок. */
  tabs: TaskTabsState;
  /** Беседа задачи. */
  conversation?: ConversationListItem;
  /** Движок вкладок правой зоны (для чата и открытых вложений). */
  cardTabsState: CardTabsState;
  collapsedGroupId: string | null;
  rowWidth: number;
  onCardTabsStateChange: (next: CardTabsState) => void;
  onSplitTab: (next: CardTabsState, areaWidth: number) => void;
  onGroupWidthsChange: (widths: number[]) => void;
  onActivateTab: (tab: TaskTabId) => void;
  onOpenFile: Parameters<React.ComponentProps<typeof ViewerHostProvider>['open']>[0] extends infer T
    ? (target: T) => void
    : never;
  onCloseFile: (fileId: string) => void;
  onAddCustomTab: (
    tab: Parameters<
      NonNullable<React.ComponentProps<typeof TaskCardSideTabs>['onAddCustomTab']>
    >[0],
    groupId?: string,
  ) => void;
  onRemoveCustomTab: (runtimeTabId: string) => void;
}

/**
 * Мобильная одноколоночная раскладка карточки задачи (`< 768px`, #1283):
 * единая полоса вкладок (`Задача · Чат · Ветка · О задаче`), 100% ширины
 * и Sticky Action Bar с кнопками бизнес-процессов внизу.
 */
export function MobileTaskCard({
  task,
  taskId,
  rootId,
  layout,
  showChat,
  showBranch,
  canBack,
  onNavigateInCard,
  onNavigateBack,
  tabHost,
  sourceTabs,
  relatedTasks,
  tabs,
  conversation,
  cardTabsState,
  collapsedGroupId,
  rowWidth,
  onCardTabsStateChange,
  onSplitTab,
  onGroupWidthsChange,
  onActivateTab,
  onOpenFile,
  onCloseFile,
  onAddCustomTab,
  onRemoveCustomTab,
}: MobileTaskCardProps) {
  const [mobileTab, setMobileTab] = useState<MobileTaskTab>('details');

  const mobileTabs = [
    { id: 'details' as const, label: ui.mobile.card.taskTabDetails, visible: true },
    { id: 'chat' as const, label: ui.mobile.card.taskTabChat, visible: showChat },
    { id: 'branch' as const, label: ui.mobile.card.taskTabBranch, visible: showBranch },
    { id: 'about' as const, label: ui.mobile.card.taskTabAbout, visible: showChat },
  ].filter((t) => t.visible);

  const activeMobileTab = mobileTabs.some((t) => t.id === mobileTab) ? mobileTab : 'details';

  // Если пользователь на десктопе разделил правую зону карточки на 2 группы вкладок,
  // на мобильном (где rowRef не монтируется и rowWidth === 0) принудительно схлопываем
  // вторую группу в единую область без мутации сохранённых prefs.
  const effectiveCollapsedGroupId =
    collapsedGroupId ??
    (cardTabsState.groups && cardTabsState.groups.length > 1
      ? (cardTabsState.groups.find((g) => !g.tabs.includes('chat'))?.id ??
        cardTabsState.groups[1]?.id ??
        null)
      : null);

  return (
    <ViewerHostProvider
      open={(target) => {
        onOpenFile(target);
        setMobileTab('chat');
      }}
    >
      <div className="flex h-full min-w-0 flex-col bg-card">
        <div
          role="tablist"
          aria-label={ui.tasks.title}
          data-no-scrollbar
          className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border bg-card px-2"
        >
          {mobileTabs.map((t) => {
            const selected = activeMobileTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setMobileTab(t.id)}
                className={cn(
                  'flex h-10 shrink-0 items-center border-b-2 px-3 text-sm font-medium whitespace-nowrap transition-colors',
                  selected
                    ? 'border-primary text-foreground'
                    : 'border-transparent text-muted-foreground hover:text-foreground',
                )}
              >
                {t.label}
              </button>
            );
          })}
        </div>

        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          {activeMobileTab === 'details' ? (
            <TaskCardDataPanel
              task={task}
              layout={layout}
              onOpenSubtask={onNavigateInCard}
              showBranch={false}
              branchOpen={false}
              onToggleBranch={() => setMobileTab('branch')}
              onOpenChat={showChat ? () => setMobileTab('chat') : undefined}
            />
          ) : activeMobileTab === 'branch' ? (
            <TaskBranchDrawer
              rootId={rootId}
              currentId={taskId}
              canBack={canBack}
              onBack={onNavigateBack}
              onNavigate={(nextId) => {
                onNavigateInCard(nextId);
                setMobileTab('details');
              }}
              onClose={() => setMobileTab('details')}
            />
          ) : activeMobileTab === 'about' ? (
            <TaskAboutDrawer task={task} onClose={() => setMobileTab('details')} />
          ) : (
            <TaskCardSideTabs
              task={task}
              host={tabHost}
              sourceTabs={sourceTabs}
              relatedTasks={relatedTasks}
              tabs={tabs}
              conversation={conversation}
              aboutOpen={false}
              showAbout={false}
              state={cardTabsState}
              groupW={[rowWidth || 390]}
              collapsedGroupId={effectiveCollapsedGroupId}
              onStateChange={onCardTabsStateChange}
              onSplitTab={onSplitTab}
              onGroupWidthsChange={onGroupWidthsChange}
              groupMin={() => 280}
              onActivate={onActivateTab}
              onClose={onCloseFile}
              onAddCustomTab={onAddCustomTab}
              onRemoveCustomTab={onRemoveCustomTab}
              onToggleAbout={() => setMobileTab('about')}
            />
          )}
        </div>
      </div>
    </ViewerHostProvider>
  );
}
