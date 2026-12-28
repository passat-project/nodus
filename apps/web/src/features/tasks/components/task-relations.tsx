import { useMemo, useState } from 'react';
import { Link2, Plus, X } from 'lucide-react';
import { taskHierarchyStrings, isCompletedState, ui, type TaskDetail } from '@nodus/contracts';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@nodus/ui/components/context-menu';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

import { withoutPatronymic } from '../../../shared/lib/format.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import { isDeactivatedUser } from '../../../shared/ui/user-deactivated-badge.js';
import { TaskStatusBadge } from '../../../shared/ui/task-status-badge.js';
import {
  relationKindLabel,
  useAddTaskRelations,
  useRemoveTaskRelation,
} from '../api/task-hierarchy-api.js';
import { useTaskRelations } from '../api/tasks-api.js';
import { TaskPickerDialog } from './task-picker-dialog.js';

/**
 * Блок «Связанные задачи» в теле карточки задачи (#1965): размещается сразу
 * под «Подзадачами» (учитывает `layout.blockVisible('relations')`). Клик по
 * строке открывает связанную задачу ЗАМЕНОЙ в той же карточке с сохранением
 * истории «Назад», а отвязка на десктопе живёт в ПКМ-меню (нулевой сдвиг `Δx = 0px`).
 */
export function TaskRelations({
  task,
  onOpen,
}: {
  task: TaskDetail;
  /** Переход в связанную задачу заменой в карточке с открытием вкладки «Связи». */
  onOpen: (id: string) => void;
}) {
  const { data } = useTaskRelations(task.id);
  const [pickerOpen, setPickerOpen] = useState(false);
  const addRelations = useAddTaskRelations(task.id);
  const removeRelation = useRemoveTaskRelation(task.id);

  const items = useMemo(() => data?.items ?? [], [data?.items]);
  const canEdit = task.access.canEdit;

  const excludeIds = useMemo(() => {
    const set = new Set<string>([task.id]);
    for (const rel of items) set.add(rel.task.id);
    return set;
  }, [items, task.id]);

  if (items.length === 0 && !canEdit) return null;

  const h = taskHierarchyStrings;

  return (
    <section className="mt-7">
      <div className="flex h-7 items-center gap-2">
        <NodeLabel label={h.relationsTitle} />
        {items.length > 0 ? (
          <span className="font-mono text-label-sm text-muted-foreground tabular-nums">
            {items.length}
          </span>
        ) : null}
        {canEdit && items.length > 0 ? (
          <button
            type="button"
            title={h.relationAdd}
            onClick={() => setPickerOpen(true)}
            className="ml-auto inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs font-medium whitespace-nowrap text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <Link2 className="size-[0.6rem] shrink-0" strokeWidth={1.75} aria-hidden />
            <span>{h.relationAddShort}</span>
          </button>
        ) : null}
      </div>

      <div className="mt-1 flex flex-col">
        {items.map((rel) => {
          const done = rel.task.stage
            ? isCompletedState(rel.task.stage.systemState, rel.task.stage.outcome)
            : false;
          const showKindBadge = rel.kind !== 'relates';
          const row = (
            <div
              key={rel.id}
              className="-mx-2 flex min-h-8 items-center gap-1 rounded-md px-2 py-1 transition-colors hover:bg-accent/40"
            >
              <button
                type="button"
                onClick={() => onOpen(rel.task.id)}
                className="flex min-w-0 flex-1 items-center gap-2 text-left"
              >
                <span className="w-8 shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
                  {rel.task.number}
                </span>
                <span
                  className={cn(
                    'min-w-0 flex-1 text-sm',
                    done && 'text-muted-foreground line-through',
                  )}
                >
                  {rel.task.title}
                </span>
                {showKindBadge ? (
                  <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                    {relationKindLabel(rel.kind, rel.direction)}
                  </span>
                ) : null}
                {rel.task.assignee ? (
                  <span
                    title={`${withoutPatronymic(rel.task.assignee.displayName)}${isDeactivatedUser(rel.task.assignee) ? ` (${ui.employees.statusDeactivated})` : ''}`}
                    className="shrink-0"
                  >
                    <PersonAvatar
                      name={rel.task.assignee.displayName}
                      avatarUrl={rel.task.assignee.avatarUrl}
                      className={cn('size-5', isDeactivatedUser(rel.task.assignee) && 'opacity-60')}
                    />
                  </span>
                ) : null}
                {rel.task.stage ? <TaskStatusBadge stage={rel.task.stage} /> : null}
              </button>
              {canEdit ? (
                <button
                  type="button"
                  aria-label={h.relationRemove}
                  title={h.relationRemove}
                  disabled={removeRelation.isPending}
                  onClick={() =>
                    removeRelation.mutate({ relationId: rel.id, otherTaskId: rel.task.id })
                  }
                  className="inline-flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground md:hidden"
                >
                  <X className="size-[0.6rem]" strokeWidth={1.75} />
                </button>
              ) : null}
            </div>
          );

          if (!canEdit) return row;

          return (
            <ContextMenu key={rel.id}>
              <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
              <ContextMenuContent className="w-auto min-w-48">
                <ContextMenuItem
                  disabled={removeRelation.isPending}
                  onSelect={() =>
                    removeRelation.mutate({ relationId: rel.id, otherTaskId: rel.task.id })
                  }
                >
                  <X className="size-[0.8rem]" strokeWidth={1.75} />
                  {h.relationRemove}
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          );
        })}

        {canEdit && items.length === 0 ? (
          <button
            type="button"
            onClick={() => setPickerOpen(true)}
            className="-mx-2 flex min-h-8 items-center gap-2 rounded-md px-2 py-1 text-left text-sm text-muted-foreground transition-colors hover:bg-accent/40 hover:text-foreground"
          >
            <Plus className="size-[0.8rem] shrink-0" strokeWidth={1.75} aria-hidden />
            <span>{h.relationAdd}</span>
          </button>
        ) : null}
      </div>

      {canEdit ? (
        <TaskPickerDialog
          open={pickerOpen}
          onOpenChange={setPickerOpen}
          title={h.relationAddTitle}
          mode="multiple"
          projectId={task.project?.id ?? null}
          excludeIds={excludeIds}
          showRelationKind
          confirmLabel={h.pickerConfirmRelate}
          pending={addRelations.isPending}
          onPickMultiple={(picked, kind) => {
            addRelations.mutate(
              { toTaskIds: picked.map((t) => t.id), kind },
              { onSuccess: () => setPickerOpen(false) },
            );
          }}
        />
      ) : null}
    </section>
  );
}
