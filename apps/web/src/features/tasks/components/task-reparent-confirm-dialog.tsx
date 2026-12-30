import type { ReactNode } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { taskHierarchyStrings, ui, type TaskDetail, type TaskListItem } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';

import { fetchAllProjectMemberIds, projectsKeys } from '../../../shared/api/projects-list.js';
import { withoutPatronymic } from '../../../shared/lib/format.js';

/** Данные для диалога подтверждения переноса ветки в другой проект / без проекта (#1965). */
export interface PendingReparentMove {
  taskId: string;
  previousParentId: string | null;
  targetParent: Pick<TaskListItem, 'id' | 'project'>;
  hasSubtasks: boolean;
  externalNames: string[];
}

/** Объединяет два `AbortSignal` (от TanStack Query и от жизненного цикла компонента). */
function combineAbortSignals(
  a?: AbortSignal,
  b?: AbortSignal,
): { signal: AbortSignal | undefined; cleanup: () => void } {
  if (!a) return { signal: b, cleanup: () => undefined };
  if (!b) return { signal: a, cleanup: () => undefined };
  if (typeof AbortSignal.any === 'function') {
    return { signal: AbortSignal.any([a, b]), cleanup: () => undefined };
  }
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (a.aborted || b.aborted) {
    ctrl.abort();
    return { signal: ctrl.signal, cleanup: () => undefined };
  }
  a.addEventListener('abort', onAbort, { once: true });
  b.addEventListener('abort', onAbort, { once: true });
  return {
    signal: ctrl.signal,
    cleanup: () => {
      a.removeEventListener('abort', onAbort);
      b.removeEventListener('abort', onAbort);
    },
  };
}

/**
 * Проверяет, нужно ли подтверждение перед сменой родителя (Вариант А, #1965):
 * если проект задачи отличается от проекта нового родителя (включая переход в «Без проекта»),
 * дополнительно подгружает участников закрытого целевого проекта для предупреждения о внешних.
 */
export async function resolveReparentConfirmation(params: {
  queryClient: QueryClient;
  task: Pick<
    TaskDetail,
    | 'id'
    | 'parentId'
    | 'project'
    | 'creator'
    | 'assignee'
    | 'participants'
    | 'observers'
    | 'subtasks'
  >;
  targetParent: Pick<TaskListItem, 'id' | 'project'>;
  signal?: AbortSignal;
}): Promise<PendingReparentMove | null> {
  const { queryClient, task, targetParent, signal } = params;
  const currentProjectId = task.project?.id ?? null;
  const targetProjectId = targetParent.project?.id ?? null;
  if (currentProjectId === targetProjectId) return null;

  const externalNames: string[] = [];
  if (targetProjectId && targetParent.project?.visibility === 'secret') {
    try {
      const ids = await queryClient.fetchQuery({
        queryKey: projectsKeys.memberIds(targetProjectId),
        queryFn: async ({ signal: qSignal }) => {
          const combined = combineAbortSignals(qSignal, signal);
          try {
            return await fetchAllProjectMemberIds(targetProjectId, combined.signal);
          } finally {
            combined.cleanup();
          }
        },
        staleTime: 30_000,
      });
      if (signal?.aborted) return null;
      const memberIds = new Set(ids);
      const people = [
        task.creator,
        ...(task.assignee ? [task.assignee] : []),
        ...task.participants,
        ...task.observers,
      ];
      const seen = new Set<string>();
      for (const person of people) {
        if (seen.has(person.id) || memberIds.has(person.id)) continue;
        seen.add(person.id);
        externalNames.push(withoutPatronymic(person.displayName));
      }
    } catch {
      if (signal?.aborted) return null;
      // При сбое загрузки состава сервер всё равно выполнит полную проверку доступа.
    }
  }

  return {
    taskId: task.id,
    previousParentId: task.parentId,
    targetParent,
    hasSubtasks: task.subtasks.length > 0,
    externalNames,
  };
}

/** Диалог подтверждения переноса задачи (и её подзадач) в проект нового родителя (#1965). */
export function TaskReparentConfirmDialog({
  pending,
  submitting = false,
  onCancel,
  onConfirm,
}: {
  pending: PendingReparentMove | null;
  submitting?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const h = taskHierarchyStrings;
  const targetProject = pending?.targetParent.project ?? null;

  return (
    <Dialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{h.reparentMoveTitle}</DialogTitle>
          <DialogDescription asChild>
            <div className="flex flex-col gap-2 text-sm text-muted-foreground">
              <p>
                {targetProject ? (
                  <>
                    {h.reparentMoveToProjectPrefix}{' '}
                    <strong className="font-medium text-foreground">«{targetProject.name}»</strong>.
                  </>
                ) : (
                  h.reparentMoveToNoProject
                )}
              </p>
              {pending?.hasSubtasks ? <p>{h.reparentMoveSubtreeNote}</p> : null}
              {pending && pending.externalNames.length > 0 ? (
                <p>
                  {h.reparentMoveExternalNote}{' '}
                  <strong className="font-medium text-foreground">
                    {pending.externalNames.join(', ')}
                  </strong>
                  .
                </p>
              ) : null}
            </div>
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="ghost" size="default" onClick={onCancel}>
            {ui.common.cancel}
          </Button>
          <Button type="button" size="default" disabled={submitting} onClick={onConfirm}>
            {h.reparentMoveConfirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Единый диалог подтверждения отвязки критичной связи задачи по крестику `×`
 * (поле «Проект» или «Родительская задача», защита от случайного сброса, #2068).
 */
export function TaskDetachConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  submitting = false,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  submitting?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription asChild>
            <div className="flex flex-col gap-2 text-sm text-muted-foreground">{description}</div>
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="ghost" size="default" onClick={onCancel}>
            {ui.common.cancel}
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="default"
            disabled={submitting}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
