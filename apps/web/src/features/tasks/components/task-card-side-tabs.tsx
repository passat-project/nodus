import { Info, MessageSquare } from 'lucide-react';
import { useMemo, type ReactNode } from 'react';
import {
  isPersonalTabId,
  ui,
  type ConversationListItem,
  type PinnedCardTab,
  type TaskDetail,
  type TaskRelation,
} from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { CardAddTabPopover } from '../../../shared/card-tabs/card-add-tab-popover.js';
import { CardSourceTabBody } from '../../../shared/card-tabs/card-source-tab-body.js';
import type {
  CardTabHostContext,
  CardTabRelatedTask,
} from '../../../shared/card-tabs/card-tabs-model.js';
import {
  useCardSourceTabs,
  type CardSourceTabsBundle,
} from '../../../shared/card-tabs/use-card-source-tabs.js';
import { ChatSearchToggle } from '../../../shared/chat/chat-panel-toggle.js';
import { FileTypeIcon } from '../../../shared/files/file-type-icon.js';
import { useViewerStore } from '../../../shared/files/viewer-store.js';
import { CardTabAreas } from '../../../shared/ui/entity-card/card-tab-areas.js';
import type { CardTabDef } from '../../../shared/ui/entity-card/card-tab-strip.js';
import type {
  CardTabGroup,
  CardTabsState,
} from '../../../shared/ui/entity-card/card-tabs-model.js';
import { TaskCardMenu } from './task-card-menu.js';
import { TaskDiscussion } from './task-discussion.js';
import { TaskFileTabView } from './task-file-tab-view.js';
import { fileIdOf, fileTabId, type TaskTabId, type TaskTabsState } from '../lib/task-tabs.js';

/**
 * Правая зона карточки задачи (#746, #637): общий движок областей вкладок.
 * «Чат» — постоянная вкладка, закреплённые типом — неснимаемые, личные через «+»
 * и вложения — закрываемые; меню карточки и «О задаче» — в правом слоте ПОСЛЕДНЕЙ
 * области. Содержимое вкладок монтируется один раз и переезжает между областями
 * без ремаунта (лента/страница/зум живы).
 */
export function TaskCardSideTabs({
  task,
  host,
  sourceTabs,
  relatedTasks = [],
  tabs,
  conversation,
  aboutOpen,
  searchOpen = false,
  showAbout,
  state,
  groupW,
  collapsedGroupId,
  onStateChange,
  onSplitTab,
  onGroupWidthsChange,
  groupMin,
  hintText,
  layoutButton,
  onActivate,
  onClose,
  onAddCustomTab,
  onRemoveCustomTab,
  onToggleAbout,
  onOpenSearch,
}: {
  task: TaskDetail;
  host?: CardTabHostContext;
  sourceTabs?: CardSourceTabsBundle;
  relatedTasks?: readonly CardTabRelatedTask[];
  tabs: TaskTabsState;
  conversation?: ConversationListItem;
  aboutOpen: boolean;
  /** Панель задачи открыта в режиме поиска по сообщениям (#1964). */
  searchOpen?: boolean;
  showAbout: boolean;
  state: CardTabsState;
  groupW: number[];
  collapsedGroupId: string | null;
  onStateChange: (next: CardTabsState) => void;
  onSplitTab?: (next: CardTabsState, areaWidth: number) => void;
  onGroupWidthsChange: (widths: number[]) => void;
  groupMin?: (group: CardTabGroup) => number;
  /** Подсказка derived-состояния («О задаче» скрыта шириной) — хром полосы. */
  hintText?: string;
  /** Кнопка разделения/соединения областей на полосе вкладок (#1199). */
  layoutButton?: ReactNode;
  onActivate: (tab: TaskTabId) => void;
  onClose: (fileId: string) => void;
  onAddCustomTab?: (tab: PinnedCardTab, groupId?: string) => void;
  onRemoveCustomTab?: (runtimeTabId: string) => void;
  onToggleAbout: () => void;
  /** Открыть поиск по сообщениям беседы задачи (#1964). */
  onOpenSearch?: () => void;
}) {
  const openFullscreen = useViewerStore((s) => s.open);
  const stripTabs: CardTabDef[] = [
    {
      id: 'chat',
      label: ui.tasks.tabChat,
      icon: <MessageSquare className="size-3.5 shrink-0 opacity-80" />,
      badge: conversation?.unreadCount,
    },
    ...(sourceTabs?.tabDefs ?? []),
    ...tabs.files.map((file) => ({
      id: fileTabId(file.fileId),
      label: file.name,
      icon: <FileTypeIcon mime={file.mime} name={file.name} className="size-3.5 shrink-0" />,
      title: file.name,
      closable: true,
    })),
  ];
  const lastGroupId = collapsedGroupId
    ? (state.groups.find((group) => group.id !== collapsedGroupId)?.id ?? null)
    : (state.groups[state.groups.length - 1]?.id ?? null);

  const panel = (tabId: string) => {
    if (tabId === 'chat') return <TaskDiscussion taskId={task.id} />;
    const sourceEntry = sourceTabs?.byRuntimeId.get(tabId);
    if (sourceEntry && host) {
      return (
        <CardSourceTabBody
          tab={sourceEntry.tab}
          host={host}
          relatedTasks={relatedTasks}
          subtasks={task.subtasks}
        />
      );
    }
    const fileId = fileIdOf(tabId as TaskTabId);
    const file = fileId ? tabs.files.find((entry) => entry.fileId === fileId) : undefined;
    return file ? (
      <TaskFileTabView task={task} target={file} onFullscreen={() => openFullscreen(file)} />
    ) : null;
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <CardTabAreas
        label={ui.tasks.tabsLabel}
        tabs={stripTabs}
        state={state}
        onSplitTab={onSplitTab}
        onStateChange={(next) => {
          onStateChange(next);
          // Хост-состояние файловых вкладок синхронно с движком: активная
          // вкладка области управляет MRU/закрытием соседа.
          const group =
            next.groups.find((entry) => entry.id === next.focusGroupId) ?? next.groups[0];
          if (group) onActivate(group.active as TaskTabId);
        }}
        renderPanel={panel}
        groupW={groupW}
        collapsedGroupId={collapsedGroupId}
        onGroupWidthsChange={onGroupWidthsChange}
        groupMin={groupMin}
        hintText={hintText}
        layoutButton={layoutButton}
        trailing={
          host && sourceTabs && onAddCustomTab
            ? (group) => (
                <CardAddTabPopover
                  host={host}
                  currentCount={sourceTabs.customCount}
                  onAdd={(tab) => onAddCustomTab(tab, group.id)}
                />
              )
            : undefined
        }
        onCloseTab={(tabId) => {
          if (isPersonalTabId(tabId)) {
            onRemoveCustomTab?.(tabId);
            return;
          }
          const fileId = fileIdOf(tabId as TaskTabId);
          if (fileId) onClose(fileId);
        }}
        canHideTab={() => false}
        actions={(group: CardTabGroup) => {
          const showSearch = Boolean(conversation && onOpenSearch && group.active === 'chat');
          const showTaskActions = group.id === lastGroupId;
          if (!showSearch && !showTaskActions) return null;
          return (
            <>
              {showSearch ? <ChatSearchToggle active={searchOpen} onOpen={onOpenSearch!} /> : null}
              {showTaskActions ? (
                <>
                  <TaskCardMenu task={task} />
                  {showAbout ? (
                    <button
                      type="button"
                      onClick={onToggleAbout}
                      aria-label={ui.tasks.aboutTask}
                      title={ui.tasks.aboutTask}
                      className={cn(
                        'shrink-0 rounded-lg p-2 transition-colors hover:bg-accent',
                        aboutOpen ? 'text-foreground' : 'text-muted-foreground',
                      )}
                    >
                      <Info className="size-4" strokeWidth={1.75} />
                    </button>
                  ) : null}
                </>
              ) : null}
            </>
          );
        }}
      />
    </div>
  );
}

/** Стабильные вкладки задачи: «Чат» — постоянная; вложения динамические. */
const TASK_STABLE_TABS = ['chat'] as const;

/** Собирает контекст вкладок-источников и полный список стабильных вкладок задачи. */
export function useTaskCardSourceTabs({
  taskId,
  task,
  relations,
}: {
  taskId: string;
  task: TaskDetail | undefined;
  relations: readonly TaskRelation[] | undefined;
}) {
  const relatedTasks: CardTabRelatedTask[] | undefined = useMemo(
    () =>
      relations?.map((rel) => ({
        id: rel.task.id,
        number: rel.task.number,
        title: rel.task.title,
        relationKind: rel.kind,
        direction: rel.direction === 'out' ? 'outgoing' : 'incoming',
      })),
    [relations],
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
  return { relatedTasks, tabHost, sourceTabs, stableTabs };
}
