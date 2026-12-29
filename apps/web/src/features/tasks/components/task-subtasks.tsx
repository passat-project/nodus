import { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, FolderOpen, Link2, Plus, Unlink } from 'lucide-react';
import type { TaskBranch, TaskDetail } from '@nodus/contracts';
import {
  taskHierarchyStrings,
  TASK_TITLE_MAX_LENGTH,
  isCompletedState,
  ui,
} from '@nodus/contracts';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@nodus/ui/components/context-menu';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

import { tasksKeys } from '../../../shared/api/tasks-keys.js';
import { openProjectFolderViaBridge } from '../../../shared/lib/card-bridge.js';
import { formatDate, withoutPatronymic } from '../../../shared/lib/format.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import { isDeactivatedUser } from '../../../shared/ui/user-deactivated-badge.js';
import { TaskStatusBadge } from '../../../shared/ui/task-status-badge.js';
import { useQuickCreate } from '../../../shared/tasks/quick-create.js';
import { TaskQuickTimerChip } from '../../../shared/tasks/task-quick-timer-chip.js';
import {
  collectTaskTreeIds,
  useAttachSubtasks,
  useReparentTask,
} from '../api/task-hierarchy-api.js';
import { isTempId } from '../lib/temp-records.js';
import { InlineAddRow } from './inline-add-row.js';
import { TaskPickerDialog } from './task-picker-dialog.js';
import {
  TaskReparentConfirmDialog,
  type PendingReparentMove,
} from './task-reparent-confirm-dialog.js';

/**
 * Подзадачи в теле карточки (#311, #1965): плотные строки-«мини-журнал» — №,
 * название, ответственный, срок, стадия. Быстрое создание новой подзадачи
 * на Enter остаётся основным действием снизу; в шапке блока справа доступна
 * кнопка «Привязать» (мультивыбор в `TaskPickerDialog`), а открепление открытой
 * подзадачи живёт в ПКМ-меню строки (без hover-кнопок и сдвига геометрии `Δx = 0px`).
 */
export function TaskSubtasks({ task, onOpen }: { task: TaskDetail; onOpen: (id: string) => void }) {
  const queryClient = useQueryClient();
  const quick = useQuickCreate();
  const [attachOpen, setAttachOpen] = useState(false);
  const [pendingAttach, setPendingAttach] = useState<{
    taskIds: string[];
    move: PendingReparentMove;
  } | null>(null);
  const attachSubtasks = useAttachSubtasks(task.id);
  const detachSubtask = useReparentTask();

  const total = task.subtasks.length;
  const closed = task.subtasks.filter((s) =>
    isCompletedState(s.stage.systemState, s.stage.outcome),
  ).length;
  const parentDeadline = task.deadline ? Date.parse(task.deadline) : null;
  const isClosed = task.stage?.systemState === 'closed';
  const canManage = task.access.canEdit && !isClosed;
  const canCreate = task.access.canCreateSubtask && !isClosed;
  const showClosedFolderLink = isClosed && Boolean(task.project && task.nodeRef);

  // Исключаем саму задачу, её предков (защита от цикла) и уже привязанных прямых детей.
  const excludeIds = useMemo(() => {
    const set = new Set<string>([task.id]);
    if (task.parentId) set.add(task.parentId);
    for (const s of task.subtasks) set.add(s.id);
    if (!attachOpen) return set;
    const branchQueries = queryClient.getQueriesData<TaskBranch>({
      queryKey: tasksKeys.branchAll(),
    });
    for (const [, branch] of branchQueries) {
      if (!branch) continue;
      const { ancestors } = collectTaskTreeIds(branch.root, task.id);
      for (const id of ancestors) set.add(id);
    }
    return set;
  }, [queryClient, task.id, task.parentId, task.subtasks, attachOpen]);

  if (total === 0 && !canManage && !canCreate && !showClosedFolderLink) return null;

  const h = taskHierarchyStrings;

  return (
    <section className="mt-7">
      <div className="flex h-7 items-center gap-2">
        <NodeLabel label={ui.tasks.subtasks} />
        {total > 0 ? (
          <span className="font-mono text-label-sm text-muted-foreground tabular-nums">
            {closed}/{total}
          </span>
        ) : null}
        {canManage ? (
          <button
            type="button"
            title={h.subtaskAttachExistingHint}
            onClick={() => setAttachOpen(true)}
            className="ml-auto inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs font-medium whitespace-nowrap text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <Link2 className="size-[0.6rem] shrink-0" strokeWidth={1.75} aria-hidden />
            <span>{h.subtaskAttachExisting}</span>
          </button>
        ) : null}
      </div>
      <div className="mt-1 flex flex-col">
        {task.subtasks.map((s) => {
          const late =
            parentDeadline !== null &&
            s.deadline !== null &&
            Date.parse(s.deadline) > parentDeadline;
          const done = isCompletedState(s.stage.systemState, s.stage.outcome);
          const pending = isTempId(s.id);
          const canDetach = canManage && !pending && s.stage.systemState !== 'closed';
          const row = (
            <div
              key={s.id}
              data-subtask-row=""
              onClick={(e) => {
                if (!pending && !(e.target as HTMLElement).closest('button,a,input,[role=button]'))
                  onOpen(s.id);
              }}
              className={cn(
                'group/row -mx-2 flex min-h-8 items-center gap-2 rounded-md px-2 py-1 transition-colors hover:bg-accent/40',
                !pending && 'cursor-pointer',
              )}
            >
              <button
                type="button"
                disabled={pending}
                onClick={() => onOpen(s.id)}
                className="flex min-w-0 flex-1 items-center gap-2 text-left"
              >
                {/* Номер темпа ещё не выдан сервером — плейсхолдер, не «0». */}
                <span className="w-8 shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
                  {pending ? '…' : s.number}
                </span>
                <span
                  className={cn(
                    'min-w-0 flex-1 text-sm',
                    done && 'text-muted-foreground line-through',
                  )}
                >
                  {s.title}
                </span>
              </button>
              {!pending ? <TaskQuickTimerChip task={s} variant="row" /> : null}
              {s.deadline ? (
                <span
                  title={late ? ui.tasks.subtaskLaterThanParent : undefined}
                  className={cn(
                    'flex shrink-0 items-center gap-1 font-mono text-label-sm tabular-nums',
                    late ? 'text-warning' : 'text-muted-foreground',
                  )}
                >
                  {late ? <AlertTriangle className="size-[0.8rem]" strokeWidth={1.75} /> : null}
                  {formatDate(s.deadline)}
                </span>
              ) : null}
              {s.assignee ? (
                <span
                  title={`${withoutPatronymic(s.assignee.displayName)}${isDeactivatedUser(s.assignee) ? ` (${ui.employees.statusDeactivated})` : ''}`}
                  className="shrink-0"
                >
                  <PersonAvatar
                    name={s.assignee.displayName}
                    avatarUrl={s.assignee.avatarUrl}
                    className={cn('size-5', isDeactivatedUser(s.assignee) && 'opacity-60')}
                  />
                </span>
              ) : null}
              <TaskStatusBadge stage={s.stage} />
              {canDetach ? (
                <button
                  type="button"
                  aria-label={h.subtaskDetach}
                  title={h.subtaskDetach}
                  disabled={detachSubtask.isPending}
                  onClick={() =>
                    detachSubtask.mutate({
                      taskId: s.id,
                      parentId: null,
                      previousParentId: task.id,
                    })
                  }
                  className="inline-flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground md:hidden"
                >
                  <Unlink className="size-[0.6rem]" strokeWidth={1.75} />
                </button>
              ) : null}
            </div>
          );

          if (!canDetach) return row;

          return (
            <ContextMenu key={s.id}>
              <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
              <ContextMenuContent className="w-auto min-w-48">
                <ContextMenuItem
                  disabled={detachSubtask.isPending}
                  onSelect={() =>
                    detachSubtask.mutate({
                      taskId: s.id,
                      parentId: null,
                      previousParentId: task.id,
                    })
                  }
                >
                  <Unlink className="size-[0.8rem]" strokeWidth={1.75} />
                  {h.subtaskDetach}
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          );
        })}
        {canCreate ? (
          <InlineAddRow
            label={ui.tasks.subtaskAdd}
            icon={<Plus className="size-[0.8rem]" strokeWidth={1.75} />}
            maxLength={TASK_TITLE_MAX_LENGTH}
            onAdd={(title) => {
              void quick.run({
                title,
                parentId: task.id,
                contextLabel: `${ui.taskCreate.contextSubtask} № ${task.number}`,
              });
            }}
          />
        ) : null}
        {showClosedFolderLink && task.project && task.nodeRef ? (
          <p className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <FolderOpen className="size-[0.8rem] shrink-0" strokeWidth={1.75} aria-hidden />
            <span>{ui.tasks.closedFolderLinkHint}</span>
            <button
              type="button"
              onClick={() => openProjectFolderViaBridge(task.project!.id, task.nodeRef!.id)}
              className="font-medium text-foreground underline-offset-2 hover:text-primary hover:underline"
            >
              {task.nodeRef.name}
            </button>
          </p>
        ) : null}
      </div>

      {canManage ? (
        <>
          <TaskPickerDialog
            open={attachOpen}
            onOpenChange={setAttachOpen}
            title={h.subtaskAttachExistingTitle}
            mode="multiple"
            projectId={task.project?.id ?? null}
            excludeIds={excludeIds}
            excludeClosed
            confirmLabel={h.pickerConfirmAttach}
            pending={attachSubtasks.isPending}
            onPickMultiple={(picked) => {
              const targetProjectId = task.project?.id ?? null;
              const crossProject = picked.some((t) => (t.project?.id ?? null) !== targetProjectId);
              if (crossProject) {
                setAttachOpen(false);
                setPendingAttach({
                  taskIds: picked.map((t) => t.id),
                  move: {
                    taskId: task.id,
                    previousParentId: null,
                    targetParent: { id: task.id, project: task.project ?? null },
                    hasSubtasks: true,
                    externalNames: [],
                  },
                });
                return;
              }
              attachSubtasks.mutate(
                picked.map((t) => t.id),
                { onSuccess: () => setAttachOpen(false) },
              );
            }}
          />
          <TaskReparentConfirmDialog
            pending={pendingAttach?.move ?? null}
            submitting={attachSubtasks.isPending}
            onCancel={() => setPendingAttach(null)}
            onConfirm={() => {
              if (!pendingAttach) return;
              attachSubtasks.mutate(pendingAttach.taskIds, {
                onSuccess: () => setPendingAttach(null),
              });
            }}
          />
        </>
      ) : null}
    </section>
  );
}
