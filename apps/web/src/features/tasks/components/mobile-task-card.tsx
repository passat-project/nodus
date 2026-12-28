import { useEffect, useRef, useState } from 'react';
import { ui, type ConversationListItem, type TaskDetail } from '@nodus/contracts';

import { registerModalLayer } from '../../../shared/attention/modal-layers.js';
import type {
  CardTabHostContext,
  CardTabRelatedTask,
} from '../../../shared/card-tabs/card-tabs-model.js';
import { CardRelatedRecordsTab } from '../../../shared/card-tabs/card-related-records-tab.js';
import { CardSourceTabBody } from '../../../shared/card-tabs/card-source-tab-body.js';
import type { CardSourceTabsBundle } from '../../../shared/card-tabs/use-card-source-tabs.js';
import { ChatSearchToggle } from '../../../shared/chat/chat-panel-toggle.js';
import { ChatSearchPanel } from '../../../shared/chat/chat-search-panel.js';
import { ViewerHostProvider } from '../../../shared/files/viewer-host.js';
import { useViewerStore } from '../../../shared/files/viewer-store.js';
import {
  consumeEscape,
  hasOpenPopperLayer,
  isEscapePassthrough,
} from '../../../shared/lib/overlay-layers.js';
import { openCardViaBridge } from '../../../shared/lib/card-bridge.js';
import type { CardTabsState } from '../../../shared/ui/entity-card/card-tabs-types.js';
import {
  MobileTabPager,
  type MobileTabItem,
} from '../../../shared/ui/entity-card/mobile-tab-pager.js';
import type { useTaskCardLayout } from '../lib/task-card-type-layout.js';
import { fileIdOf, fileTabId, type TaskTabId, type TaskTabsState } from '../lib/task-tabs.js';
import { MobileTaskTimer } from './mobile-task-timer.js';
import { TaskAboutDrawer } from './task-about-drawer.js';
import { TaskBranchDrawer } from './task-branch-drawer.js';
import { TaskCardDataPanel } from './task-card-data-panel.js';
import type { TaskCardSideTabs } from './task-card-side-tabs.js';
import { TaskFileTabView } from './task-file-tab-view.js';
import { TaskDiscussion } from './task-discussion.js';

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
  /** Обновление корня дерева ветки после смены/открепления родителя (#1965). */
  onResetRoot?: (id: string) => void;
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
 * единая полоса вкладок (`Задача · Чат · Таймер · Подзадачи · Связи · О задаче`),
 * бесшовный двухпанельный свайп-пейджер с затемнением (`MobileTabPager`)
 * и сохранением состояния посещённых вкладок.
 */
export function MobileTaskCard({
  task,
  taskId,
  rootId,
  layout,
  showChat,
  showBranch,
  canBack,
  onNavigateBack,
  onResetRoot,
  tabHost,
  sourceTabs,
  relatedTasks,
  tabs,
  conversation,
  onOpenFile,
  onCloseFile,
}: MobileTaskCardProps) {
  const [mobileTab, setMobileTab] = useState<string>('details');
  const [searchOpen, setSearchOpen] = useState(false);
  const searchOverlayRef = useRef<HTMLDivElement>(null);
  const openFullscreen = useViewerStore((s) => s.open);
  const sourceDefs = sourceTabs?.tabDefs ?? [];

  // Блокируем пометку входящих прочитанными, пока полноэкранный поиск накрывает ленту (#1516, #1964).
  useEffect(() => {
    if (!searchOpen || !searchOverlayRef.current) return;
    return registerModalLayer(searchOverlayRef.current);
  }, [searchOpen]);

  // Закрытие полноэкранного поиска по Escape вне поля ввода (канон «один Escape = один слой», #1964).
  useEffect(() => {
    if (!searchOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (event.defaultPrevented && !isEscapePassthrough(event)) return;
      if (hasOpenPopperLayer()) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest?.('input, textarea, select')) return;
      event.preventDefault();
      consumeEscape(event);
      setSearchOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [searchOpen]);

  // Идентификатор первой вкладки подзадач (для переключения из тела задачи).
  const firstSubtasksTabId = (() => {
    const related = sourceDefs.find(
      (def) => sourceTabs?.byRuntimeId.get(def.id)?.tab.source?.kind === 'related_records',
    );
    return related ? `${related.id}:subtasks` : 'branch:subtasks';
  })();

  // Одна полоса вкладок телефона: главные «Задача · Чат · Таймер» первыми, остальные правее.
  const mobileTabs: MobileTabItem[] = [
    { id: 'details', label: ui.mobile.card.taskTabDetails },
    ...(showChat
      ? [{ id: 'chat', label: ui.mobile.card.taskTabChat, badge: conversation?.unreadCount }]
      : []),
    ...(layout.blockVisible('time') ? [{ id: 'timer', label: ui.mobile.card.taskTabTimer }] : []),
    // «Связанные записи» на телефоне — две вкладки той же полосы, без групп внутри.
    ...sourceDefs.flatMap<MobileTabItem>((def) =>
      sourceTabs?.byRuntimeId.get(def.id)?.tab.source?.kind === 'related_records'
        ? [
            {
              id: `${def.id}:subtasks`,
              label: ui.cardSourceTabs.relatedRecords.subtasksGroup,
            },
            {
              id: `${def.id}:relations`,
              label: ui.cardSourceTabs.relatedRecords.relationsGroup,
            },
          ]
        : [{ id: def.id, label: def.label }],
    ),
    ...(showBranch && sourceDefs.length === 0
      ? [
          { id: 'branch:subtasks', label: ui.tasks.subtasks },
          { id: 'branch:relations', label: ui.tasks.branchRelations },
        ]
      : []),
    ...tabs.files.map<MobileTabItem>((file) => ({
      id: fileTabId(file.fileId),
      label: file.name,
      closable: true,
      onClose: () => {
        onCloseFile(file.fileId);
        if (mobileTab === fileTabId(file.fileId)) setMobileTab('details');
      },
    })),
    // Вкладка «О задаче» содержит историю событий — нужна даже при выключенном чате.
    { id: 'about', label: ui.mobile.card.taskTabAbout },
  ];

  const active = mobileTabs.some((t) => t.id === mobileTab) ? mobileTab : 'details';

  /** Открытие карточки другой задачи поверх стека (возврат по стрелке «Назад» в родителя, #1283). */
  const openRelatedTask = (nextId: string) => {
    if (nextId === taskId) {
      setMobileTab('details');
      return;
    }
    openCardViaBridge({ kind: 'task', id: nextId });
  };

  const renderPanel = (tabId: string) => {
    if (tabId === 'details') {
      return (
        <TaskCardDataPanel
          task={task}
          layout={layout}
          onOpenSubtask={openRelatedTask}
          onOpenRelated={openRelatedTask}
          onReparented={() => onResetRoot?.(taskId)}
          showBranch={false}
          branchOpen={false}
          onToggleBranch={() => setMobileTab(firstSubtasksTabId)}
          onFileRemoved={onCloseFile}
          onOpenChat={showChat ? () => setMobileTab('chat') : undefined}
          onOpenTime={layout.blockVisible('time') ? () => setMobileTab('timer') : undefined}
        />
      );
    }
    if (tabId === 'chat') {
      return <TaskDiscussion taskId={task.id} />;
    }
    const [sourceId, section] = tabId.split(':') as [string, 'subtasks' | 'relations' | undefined];
    if (sourceId === 'branch') {
      return (
        <TaskBranchDrawer
          fixedTab={section === 'relations' ? 'relations' : 'subtasks'}
          rootId={rootId}
          currentId={taskId}
          currentTask={task}
          canBack={canBack}
          onBack={onNavigateBack}
          onNavigate={openRelatedTask}
          onResetRoot={onResetRoot}
          onClose={() => setMobileTab('details')}
        />
      );
    }
    if (tabId === 'timer') {
      return <MobileTaskTimer task={task} />;
    }
    if (tabId === 'about') {
      return (
        <TaskAboutDrawer
          task={task}
          onJumpToChat={showChat ? () => setMobileTab('chat') : undefined}
        />
      );
    }
    const source = sourceTabs?.byRuntimeId.get(sourceId);
    if (source && section) {
      return (
        <CardRelatedRecordsTab
          hostKind="task"
          relations={section === 'relations' ? relatedTasks : []}
          subtasks={section === 'subtasks' ? task.subtasks : []}
        />
      );
    }
    if (source) {
      return (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <CardSourceTabBody
            tab={source.tab}
            host={tabHost}
            relatedTasks={relatedTasks}
            subtasks={task.subtasks}
          />
        </div>
      );
    }
    const fileId = fileIdOf(tabId as TaskTabId);
    const file = fileId ? tabs.files.find((entry) => entry.fileId === fileId) : undefined;
    if (file) {
      return (
        <TaskFileTabView task={task} target={file} onFullscreen={() => openFullscreen(file)} />
      );
    }
    return null;
  };

  return (
    <ViewerHostProvider
      open={(target) => {
        onOpenFile(target);
        setMobileTab(fileTabId(target.fileId));
      }}
    >
      <div className="relative flex h-full min-w-0 flex-col">
        <MobileTabPager
          label={ui.tasks.title}
          tabs={mobileTabs}
          activeId={active}
          onTabChange={setMobileTab}
          trailing={
            active === 'chat' && conversation ? (
              <ChatSearchToggle active={searchOpen} onOpen={() => setSearchOpen(true)} />
            ) : undefined
          }
          renderPanel={renderPanel}
        />
        {conversation && searchOpen ? (
          <div
            ref={searchOverlayRef}
            data-no-swipe=""
            className="absolute inset-0 z-30 flex flex-col bg-card"
          >
            <ChatSearchPanel
              conversationId={conversation.id}
              isFavorites={false}
              active={searchOpen}
              overFiles={false}
              onBack={() => setSearchOpen(false)}
              onClose={() => setSearchOpen(false)}
              onAfterJump={() => {
                setMobileTab('chat');
                setSearchOpen(false);
              }}
              headerClass="h-12"
            />
          </div>
        ) : null}
      </div>
    </ViewerHostProvider>
  );
}
