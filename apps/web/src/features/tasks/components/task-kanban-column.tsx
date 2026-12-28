import { TASK_TITLE_MAX_LENGTH, ui, type TaskListItem } from '@nodus/contracts';

import type { MergedKanbanColumn } from '../../../shared/lib/board/merged-columns.js';
import { BoardColumn } from '../../../shared/ui/board/board-column.js';
import { BoardSortableCard } from '../../../shared/ui/board/board-sortable-card.js';
import type { FieldDef, ViewField } from '../../../shared/views/use-view-fields.js';
import type { KanbanSecondaryItem } from './kanban-card-more-menu.js';
import { TaskKanbanCard } from './task-kanban-card.js';

/**
 * Колонка канбана раздела «Задачи» (#438): шапка со счётчиком,
 * быстрое создание `+` (только для создаваемых вручную типов, #1689) и сортируемые карточки.
 */
export function TaskKanbanColumn({
  stage,
  cards,
  filtering,
  totalCount,
  hasNext,
  loadingMore,
  onLoadMore,
  dropDisabled,
  dndDisabled,
  isAllTypes,
  canQuickCreate = true,
  numberById,
  isVisible,
  fields,
  busyTaskId,
  onRunPrimaryAction,
  onRunSecondaryAction,
  onQuickCreate,
}: {
  stage: MergedKanbanColumn;
  cards: TaskListItem[];
  filtering: boolean;
  totalCount: number;
  hasNext: boolean;
  loadingMore: boolean;
  onLoadMore: (columnId: string) => void;
  dropDisabled: boolean;
  dndDisabled: boolean;
  isAllTypes: boolean;
  /** Можно ли создавать задачи выбранного типа вручную (скрывает `+` для служебных типов, #1689). */
  canQuickCreate?: boolean;
  numberById: Map<string, number>;
  isVisible: (id: string) => boolean;
  fields: ViewField<FieldDef>[];
  busyTaskId: string | null;
  onRunPrimaryAction: (task: TaskListItem) => void;
  onRunSecondaryAction: (task: TaskListItem, item: KanbanSecondaryItem) => void;
  onQuickCreate?: (stageId: string, title: string) => void | boolean | Promise<boolean | void>;
}) {
  const singleStageId = stage.stageIds.length === 1 ? stage.stageIds[0] : undefined;
  return (
    <BoardColumn
      stage={stage}
      count={filtering ? cards.length : totalCount}
      total={filtering ? totalCount : undefined}
      cardIds={cards.map((t) => t.id)}
      hasNext={hasNext}
      loadingMore={loadingMore}
      onLoadMore={onLoadMore}
      emptyLabel={ui.tasks.emptyColumn}
      dropLabel={ui.tasks.dropHere}
      dropDisabled={dropDisabled}
      quickAdd={
        !isAllTypes &&
        canQuickCreate &&
        singleStageId &&
        stage.systemState !== 'closed' &&
        onQuickCreate
          ? {
              placeholder: ui.tasks.quickTaskPlaceholder,
              addButtonLabel: ui.tasks.create,
              maxLength: TASK_TITLE_MAX_LENGTH,
              onCreate: (_colId, title) => onQuickCreate(singleStageId, title),
            }
          : undefined
      }
    >
      {cards.map((task) => (
        <BoardSortableCard key={task.id} id={task.id} disabled={dndDisabled}>
          {({ placeholder }) => (
            <TaskKanbanCard
              task={task}
              parentNumber={task.parentId ? numberById.get(task.parentId) : undefined}
              isVisible={isVisible}
              fields={fields}
              placeholder={placeholder}
              showStageBadge={isAllTypes}
              onRunPrimaryAction={onRunPrimaryAction}
              onRunSecondaryAction={onRunSecondaryAction}
              primaryActionPending={busyTaskId === task.id}
            />
          )}
        </BoardSortableCard>
      ))}
    </BoardColumn>
  );
}
