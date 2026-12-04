import { useQueryClient } from '@tanstack/react-query';
import type { TaskListItem } from '@nodus/contracts';

import { useOpenCard } from '../../../app/shell/use-card-stack.js';
import { BoardTaskCard } from '../../../shared/ui/board/board-task-card.js';
import type { FieldDef } from '../../../shared/views/use-view-fields.js';
import { usePrefetchTask } from '../api/tasks-api.js';
import {
  KanbanCardMoreMenu,
  prefetchKanbanMoreActions,
  type KanbanSecondaryItem,
} from './kanban-card-more-menu.js';

/** Карточка канбана задач (#438): общая презентационная `BoardTaskCard` +
 *  открытие карточки в стеке, префетч по ховеру, бейдж статуса (в режиме
 *  «Все типы») и встроенная split-кнопка с двухшаговым подтверждением и
 *  выпадающим меню остальных доступных действий. */
export function TaskKanbanCard({
  task,
  parentNumber,
  isVisible,
  fields,
  overlay = false,
  placeholder = false,
  showStageBadge = false,
  onRunPrimaryAction,
  onRunSecondaryAction,
  primaryActionPending = false,
}: {
  task: TaskListItem;
  parentNumber?: number;
  isVisible: (fieldId: string) => boolean;
  fields?: readonly FieldDef[];
  overlay?: boolean;
  placeholder?: boolean;
  /** Показывать компактный бейдж реального статуса процесса (режим «Все типы»). */
  showStageBadge?: boolean;
  onRunPrimaryAction?: (task: TaskListItem) => void;
  onRunSecondaryAction?: (task: TaskListItem, item: KanbanSecondaryItem) => void;
  primaryActionPending?: boolean;
}) {
  const openCard = useOpenCard();
  const prefetch = usePrefetchTask();
  const queryClient = useQueryClient();

  return (
    <BoardTaskCard
      task={task}
      parentNumber={parentNumber}
      isVisible={isVisible}
      fields={fields}
      overlay={overlay}
      placeholder={placeholder}
      showStageBadge={showStageBadge}
      onHover={(t) => {
        prefetch(t.id);
        if (t.primaryAction?.hasMore) prefetchKanbanMoreActions(queryClient, t.id);
      }}
      onOpen={(t, rect) => openCard({ kind: 'task', id: t.id }, rect)}
      onRunPrimaryAction={onRunPrimaryAction}
      renderMoreActions={
        onRunSecondaryAction
          ? (t) =>
              t.primaryAction ? (
                <KanbanCardMoreMenu
                  taskId={t.id}
                  primary={t.primaryAction}
                  disabled={primaryActionPending}
                  onSelect={(item) => onRunSecondaryAction(t, item)}
                />
              ) : null
          : undefined
      }
      primaryActionPending={primaryActionPending}
    />
  );
}
