import { useEffect, useRef, useState } from 'react';
import { ui, type ConversationListItem, type TaskDetail } from '@nodus/contracts';
import { revealTab } from '../../../shared/lib/reveal-tab.js';
import { cn } from '@nodus/ui/lib/utils';

import type {
  CardTabHostContext,
  CardTabRelatedTask,
} from '../../../shared/card-tabs/card-tabs-model.js';
import type { CardSourceTabsBundle } from '../../../shared/card-tabs/use-card-source-tabs.js';
import { ViewerHostProvider } from '../../../shared/files/viewer-host.js';
import type { CardTabsState } from '../../../shared/ui/entity-card/card-tabs-types.js';
import type { useTaskCardLayout } from '../lib/task-card-type-layout.js';
import { fileIdOf, fileTabId, type TaskTabId, type TaskTabsState } from '../lib/task-tabs.js';
import { TaskAboutDrawer } from './task-about-drawer.js';
import { TaskBranchDrawer } from './task-branch-drawer.js';
import { TaskCardDataPanel } from './task-card-data-panel.js';
import { MobileTaskTimer } from './mobile-task-timer.js';
import { TaskCardSideTabs } from './task-card-side-tabs.js';
import { TaskDiscussion } from './task-discussion.js';
import { CardRelatedRecordsTab } from '../../../shared/card-tabs/card-related-records-tab.js';
import { CardSourceTabBody } from '../../../shared/card-tabs/card-source-tab-body.js';
import { FileViewerBody } from '../../../shared/files/file-viewer-body.js';
import { useViewerStore } from '../../../shared/files/viewer-store.js';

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
  onOpenFile,
}: MobileTaskCardProps) {
  const [mobileTab, setMobileTab] = useState<string>('details');
  const openFullscreen = useViewerStore((s) => s.open);
  const sourceDefs = sourceTabs?.tabDefs ?? [];

  // Одна полоса вкладок телефона: без вложенных областей, «+» и настройки видов.
  const mobileTabs = [
    { id: 'details', label: ui.mobile.card.taskTabDetails, visible: true },
    { id: 'chat', label: ui.mobile.card.taskTabChat, visible: showChat },
    // «Связанные записи» на телефоне — две вкладки той же полосы, без групп внутри.
    ...sourceDefs.flatMap((def) =>
      sourceTabs?.byRuntimeId.get(def.id)?.tab.source?.kind === 'related_records'
        ? [
            {
              id: `${def.id}:subtasks`,
              label: ui.cardSourceTabs.relatedRecords.subtasksGroup,
              visible: true,
            },
            {
              id: `${def.id}:relations`,
              label: ui.cardSourceTabs.relatedRecords.relationsGroup,
              visible: true,
            },
          ]
        : [{ id: def.id, label: def.label, visible: true }],
    ),
    {
      id: 'branch:subtasks',
      label: ui.tasks.subtasks,
      visible: showBranch && sourceDefs.length === 0,
    },
    {
      id: 'branch:relations',
      label: ui.tasks.branchRelations,
      visible: showBranch && sourceDefs.length === 0,
    },
    ...tabs.files.map((file) => ({ id: fileTabId(file.fileId), label: file.name, visible: true })),
    { id: 'timer', label: ui.mobile.card.taskTabTimer, visible: layout.blockVisible('time') },
    { id: 'about', label: ui.mobile.card.taskTabAbout, visible: showChat },
  ].filter((t) => t.visible);

  const active = mobileTabs.some((t) => t.id === mobileTab) ? mobileTab : 'details';
  const stripRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    revealTab(stripRef.current?.querySelector('[aria-selected=true]'));
  }, [active]);
  const [sourceId, section] = active.split(':') as [string, 'subtasks' | 'relations' | undefined];
  const source = sourceTabs?.byRuntimeId.get(sourceId);
  const fileId = fileIdOf(active as TaskTabId);
  const file = fileId ? tabs.files.find((entry) => entry.fileId === fileId) : undefined;

  return (
    <ViewerHostProvider
      open={(target) => {
        onOpenFile(target);
        setMobileTab(fileTabId(target.fileId));
      }}
    >
      <div className="flex h-full min-w-0 flex-col bg-card">
        <div
          ref={stripRef}
          role="tablist"
          aria-label={ui.tasks.title}
          data-no-scrollbar
          className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border bg-card px-2"
        >
          {mobileTabs.map((t) => {
            const selected = active === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setMobileTab(t.id)}
                className={cn(
                  'flex h-12 max-w-56 shrink-0 items-center truncate border-b-2 px-3 text-[15px] font-medium whitespace-nowrap transition-colors',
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
          {active === 'details' ? (
            <TaskCardDataPanel
              task={task}
              layout={layout}
              onOpenSubtask={onNavigateInCard}
              showBranch={false}
              branchOpen={false}
              onToggleBranch={() => setMobileTab('branch:subtasks')}
              onOpenChat={showChat ? () => setMobileTab('chat') : undefined}
            />
          ) : active === 'chat' ? (
            <TaskDiscussion taskId={task.id} />
          ) : sourceId === 'branch' ? (
            <TaskBranchDrawer
              fixedTab={section === 'relations' ? 'relations' : 'subtasks'}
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
          ) : active === 'timer' ? (
            <MobileTaskTimer task={task} />
          ) : active === 'about' ? (
            <TaskAboutDrawer task={task} />
          ) : source && section ? (
            <CardRelatedRecordsTab
              hostKind="task"
              relations={section === 'relations' ? relatedTasks : []}
              subtasks={section === 'subtasks' ? task.subtasks : []}
            />
          ) : source ? (
            <div className="min-h-0 flex-1 overflow-y-auto">
              <CardSourceTabBody
                tab={source.tab}
                host={tabHost}
                relatedTasks={relatedTasks}
                subtasks={task.subtasks}
              />
            </div>
          ) : file ? (
            <FileViewerBody target={file} fit="width" onFullscreen={() => openFullscreen(file)} />
          ) : null}
        </div>
      </div>
    </ViewerHostProvider>
  );
}
