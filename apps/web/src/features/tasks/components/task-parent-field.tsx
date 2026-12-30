import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronDown, X } from 'lucide-react';
import {
  taskHierarchyStrings,
  ui,
  type TaskBranch,
  type TaskDetail,
  type TaskListItem,
} from '@nodus/contracts';

import { tasksKeys } from '../../../shared/api/tasks-keys.js';
import {
  canReparentTaskDetail,
  collectTaskTreeIds,
  useReparentTask,
} from '../api/task-hierarchy-api.js';
import { TaskPickerDialog } from './task-picker-dialog.js';
import {
  resolveReparentConfirmation,
  TaskDetachConfirmDialog,
  TaskReparentConfirmDialog,
  type PendingReparentMove,
} from './task-reparent-confirm-dialog.js';

/**
 * Поле «Родительская задача» в карточке задачи (#1965, эталон `TaskProjectField`):
 * клик по родителю открывает его заменой в той же карточке (с кнопкой «Назад»),
 * кнопка выбора открывает большое окно `TaskPickerDialog`, крестик открепляет
 * задачу («Сделать самостоятельной»). У закрытой задачи редактирование отключено.
 */
export function TaskParentField({
  task,
  onOpenTask,
  onReparented,
}: {
  task: TaskDetail;
  /** Переход в родительскую задачу заменой в карточке (сохраняет историю «Назад»). */
  onOpenTask?: (id: string) => void;
  /** Уведомляет карточку о смене родителя, чтобы левая панель перестроила корень ветки. */
  onReparented?: () => void;
}) {
  const queryClient = useQueryClient();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [pendingMove, setPendingMove] = useState<PendingReparentMove | null>(null);
  const [confirmDetach, setConfirmDetach] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);

  useEffect(() => {
    setConfirmDetach(false);
    setPendingMove(null);
    setPickerOpen(false);
    setResolving(false);
    return () => {
      seqRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [task.id]);

  const reparent = useReparentTask({
    onSuccess: () => {
      setPickerOpen(false);
      setPendingMove(null);
      onReparented?.();
    },
  });

  const isClosed = task.stage.systemState === 'closed';
  const canEdit = canReparentTaskDetail(task);

  // Исключаем саму задачу, текущего родителя и всех известных потомков (защита от цикла в UI).
  const excludeIds = useMemo(() => {
    const set = new Set<string>([task.id]);
    if (task.parentId) set.add(task.parentId);
    for (const sub of task.subtasks) set.add(sub.id);
    if (!pickerOpen) return set;
    const branchQueries = queryClient.getQueriesData<TaskBranch>({
      queryKey: tasksKeys.branchAll(),
    });
    for (const [, branch] of branchQueries) {
      if (!branch) continue;
      const { descendants } = collectTaskTreeIds(branch.root, task.id);
      for (const id of descendants) set.add(id);
    }
    return set;
  }, [queryClient, task.id, task.parentId, task.subtasks, pickerOpen]);

  async function handlePickParent(targetParent: TaskListItem) {
    if (resolving || reparent.isPending) return;
    const seq = ++seqRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setResolving(true);
    try {
      const confirm = await resolveReparentConfirmation({
        queryClient,
        task,
        targetParent,
        signal: controller.signal,
      });
      if (controller.signal.aborted || seqRef.current !== seq) return;
      if (confirm) {
        setPickerOpen(false);
        setPendingMove(confirm);
        return;
      }
      reparent.mutate({
        taskId: task.id,
        parentId: targetParent.id,
        previousParentId: task.parentId,
      });
    } finally {
      if (seqRef.current === seq) setResolving(false);
    }
  }

  function handleDetach() {
    setConfirmDetach(false);
    reparent.mutate({
      taskId: task.id,
      parentId: null,
      previousParentId: task.parentId,
    });
  }

  const h = taskHierarchyStrings;
  const parentLabel =
    task.parentNumber != null && task.parentTitle
      ? `№ ${task.parentNumber} · ${task.parentTitle}`
      : task.parentNumber != null
        ? `№ ${task.parentNumber}`
        : null;

  const overlays = (
    <>
      <TaskPickerDialog
        open={pickerOpen}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            seqRef.current += 1;
            abortRef.current?.abort();
            abortRef.current = null;
            setResolving(false);
          }
          setPickerOpen(nextOpen);
        }}
        title={task.parentId ? h.parentChange : h.parentPick}
        mode="single"
        projectId={task.project?.id ?? null}
        excludeIds={excludeIds}
        excludeClosed
        pending={reparent.isPending || resolving}
        onPickSingle={(picked) => void handlePickParent(picked)}
      />
      <TaskReparentConfirmDialog
        pending={pendingMove}
        submitting={reparent.isPending}
        onCancel={() => setPendingMove(null)}
        onConfirm={() => {
          if (!pendingMove) return;
          reparent.mutate({
            taskId: pendingMove.taskId,
            parentId: pendingMove.targetParent.id,
            previousParentId: pendingMove.previousParentId,
          });
        }}
      />
      <TaskDetachConfirmDialog
        open={confirmDetach && Boolean(task.parentId)}
        title={h.detachParentTitle}
        confirmLabel={h.detachParentConfirm}
        submitting={reparent.isPending}
        onCancel={() => setConfirmDetach(false)}
        onConfirm={handleDetach}
        description={
          <p>
            {h.detachParentPrefix}{' '}
            <strong className="font-medium text-foreground">«{parentLabel}»</strong>{' '}
            {h.detachParentSuffix}
          </p>
        }
      />
    </>
  );

  if (!canEdit) {
    return task.parentId && parentLabel ? (
      <button
        type="button"
        title={isClosed ? h.parentClosedHint : parentLabel}
        onClick={() => onOpenTask?.(task.parentId!)}
        className="flex min-w-0 items-center gap-1 text-left text-sm text-info hover:underline"
      >
        <span className="truncate">{parentLabel}</span>
      </button>
    ) : (
      <span title={isClosed && task.access.canEdit ? h.parentClosedHint : undefined}>
        {ui.common.notSet}
      </span>
    );
  }

  if (!task.parentId || !parentLabel) {
    return (
      <>
        {overlays}
        <button
          type="button"
          aria-label={h.parentPick}
          onClick={() => setPickerOpen(true)}
          className="-mx-1 inline-flex h-6 max-w-full items-center gap-1 rounded-md px-1 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <span className="truncate">{ui.common.notSet}</span>
          <ChevronDown className="size-[0.6rem] shrink-0 opacity-70" strokeWidth={1.75} />
        </button>
      </>
    );
  }

  return (
    <>
      {overlays}
      <div className="flex min-w-0 items-center gap-1">
        <button
          type="button"
          title={parentLabel}
          onClick={() => onOpenTask?.(task.parentId!)}
          className="flex min-w-0 items-center gap-1 text-left text-sm text-info hover:underline"
        >
          <span className="truncate">{parentLabel}</span>
        </button>
        <button
          type="button"
          aria-label={h.parentChange}
          title={h.parentChange}
          disabled={reparent.isPending}
          onClick={() => setPickerOpen(true)}
          className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <ChevronDown className="size-[0.6rem]" strokeWidth={1.75} />
        </button>
        <button
          type="button"
          aria-label={h.parentDetach}
          title={h.parentDetach}
          disabled={reparent.isPending}
          onClick={() => setConfirmDetach(true)}
          className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <X className="size-[0.6rem]" strokeWidth={1.75} />
        </button>
      </div>
    </>
  );
}
