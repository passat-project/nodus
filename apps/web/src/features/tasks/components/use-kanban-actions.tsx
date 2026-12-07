import { useCallback, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ui,
  type ExecuteActionBody,
  type ExecuteTransitionBody,
  type ExecuteTransitionResult,
  type TaskDetail,
  type TaskListItem,
  type WorkflowAction,
  type WorkflowTransition,
} from '@nodus/contracts';

import { useOpenCard } from '../../../app/shell/use-card-stack.js';
import { api } from '../../../shared/api-client.js';
import { toastApiError } from '../../../shared/api/error-toast.js';
import { invalidateAfterTaskMutation, invalidateNow } from '../../../shared/api/task-invalidate.js';
import { tasksKeys } from '../../../shared/api/tasks-keys.js';
import { useCustomFieldDefinitions } from '../../../shared/custom-fields/queries.js';
import {
  targetStagesForTask,
  type MergedKanbanColumn,
} from '../../../shared/lib/board/merged-columns.js';
import { type TransitionWindowError } from '../../../shared/workflow/transition-window/transition-window.js';
import { transitionWindowError } from '../api/transitions-api.js';
import {
  runKanbanAction,
  runKanbanStageMove,
  runKanbanTransition,
} from '../lib/kanban-action-exec.js';
import {
  KanbanActionOverlays,
  type BlockedDialogState,
  type MoveCallbacks,
  type PendingWindowState,
  type TargetPickerState,
} from './kanban-action-overlays.js';
import type { KanbanSecondaryItem } from './kanban-card-more-menu.js';

/**
 * Оркестратор быстрых действий канбана (#438):
 * 1) нажатие встроенной главной кнопки на карточке (без окна — сразу в 1 клик,
 *    с окном — открывает `TransitionWindow`, сбор отметок — открывает карточку);
 * 2) перенос карточки (DnD) в другую колонку по реальным статусам маршрута:
 *    - если целевых статусов данного типа в объединённой колонке несколько —
 *      спрашивает, в какой именно перевести;
 *    - если переход требует окно — открывает `TransitionWindow` прямо на дропе
 *      (отмена возвращает карточку назад);
 *    - если переход свободный — выполняет сразу и обновляет счётчики.
 */
export function useKanbanActions(columns: readonly MergedKanbanColumn[]) {
  const queryClient = useQueryClient();
  const openCard = useOpenCard();
  const { data: definitions } = useCustomFieldDefinitions('task');
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [windowState, setWindowState] = useState<PendingWindowState | null>(null);
  const [windowSubmitting, setWindowSubmitting] = useState(false);
  const [windowError, setWindowError] = useState<TransitionWindowError | null>(null);
  const [blockedDialog, setBlockedDialog] = useState<BlockedDialogState | null>(null);
  const [blockedSubmitting, setBlockedSubmitting] = useState(false);
  const [targetPicker, setTargetPicker] = useState<TargetPickerState | null>(null);

  const refreshAfterMutation = useCallback(
    (taskId: string) => {
      invalidateAfterTaskMutation(queryClient, taskId);
      queryClient.removeQueries({ queryKey: ['tasks', 'card-more-actions', taskId] });
      void invalidateNow(queryClient, tasksKeys.stages());
      void invalidateNow(queryClient, tasksKeys.kanbanAll());
      void invalidateNow(queryClient, tasksKeys.listPages());
    },
    [queryClient],
  );

  /** Загружает деталь задачи для контекста окна перехода/действия. */
  const loadDetail = useCallback(
    (taskId: string) =>
      queryClient.fetchQuery({
        queryKey: tasksKeys.detail(taskId),
        queryFn: () => api<TaskDetail>(`/tasks/${taskId}`),
        staleTime: 10_000,
      }),
    [queryClient],
  );

  const openActionWindow = useCallback((state: PendingWindowState) => {
    setWindowError(null);
    setWindowState(state);
  }, []);

  /** Выполнить переход к конкретной стадии (используется DnD). */
  const executeStageMove = useCallback(
    (
      task: TaskListItem,
      targetStageId: string,
      index: number,
      dnd: MoveCallbacks,
      fromStageId?: string,
    ) =>
      runKanbanStageMove(
        task,
        targetStageId,
        index,
        dnd,
        {
          loadDetail,
          openWindow: openActionWindow,
          openBlockedDialog: setBlockedDialog,
          refresh: refreshAfterMutation,
        },
        fromStageId,
      ),
    [loadDetail, openActionWindow, refreshAfterMutation],
  );

  /** Обработчик `onMove` для `useKanbanBoard`. */
  const handleBoardMove = useCallback(
    (
      task: TaskListItem | undefined,
      vars: { taskId: string; stageId: string; fromStageId?: string; index: number },
      opts: MoveCallbacks,
    ) => {
      if (!task) {
        opts.onError();
        opts.onSettled();
        return;
      }
      const targetColumn = columns.find((col) => col.id === vars.stageId);
      if (!targetColumn) {
        opts.onError();
        opts.onSettled();
        return;
      }
      const candidates = targetStagesForTask(targetColumn, task.type.id);
      if (candidates.length === 0) {
        toast.error(ui.tasks.dropNotAllowed);
        opts.onError();
        opts.onSettled();
        return;
      }
      if (candidates.length > 1) {
        setTargetPicker({
          task,
          stages: candidates,
          index: vars.index,
          fromStageId: vars.fromStageId,
          dnd: opts,
        });
        return;
      }
      void executeStageMove(task, candidates[0]!.id, vars.index, opts, vars.fromStageId);
    },
    [columns, executeStageMove],
  );

  /** Нажатие встроенной главной кнопки-действия на карточке канбана (#438). */
  const runPrimaryAction = useCallback(
    async (task: TaskListItem) => {
      const primary = task.primaryAction;
      if (!primary || busyTaskId === task.id) return;
      if (primary.kind === 'press') {
        openCard({ kind: 'task', id: task.id });
        return;
      }
      setBusyTaskId(task.id);
      const ctx = {
        loadDetail,
        openWindow: openActionWindow,
        openBlockedDialog: setBlockedDialog,
        refresh: refreshAfterMutation,
      };
      try {
        if (primary.kind === 'transition') {
          if (!primary.needsForm && !primary.blocked) {
            await api<ExecuteTransitionResult>(`/tasks/${task.id}/transitions/${primary.id}`, {
              method: 'POST',
              body: {},
            });
            refreshAfterMutation(task.id);
            return;
          }
          const transitions = await api<WorkflowTransition[]>(`/tasks/${task.id}/transitions`);
          const transition = transitions.find((t) => t.id === primary.id);
          if (!transition) {
            refreshAfterMutation(task.id);
            return;
          }
          await runKanbanTransition(task.id, transition, ctx);
          return;
        }
        if (!primary.needsForm && !primary.blocked) {
          await api(`/tasks/${task.id}/actions/${primary.id}/press`, { method: 'POST', body: {} });
          toast.success(ui.tasks.actionDone);
          refreshAfterMutation(task.id);
          return;
        }
        const actions = await api<WorkflowAction[]>(`/tasks/${task.id}/actions`);
        const action = actions.find((a) => a.id === primary.id);
        if (!action) {
          refreshAfterMutation(task.id);
          return;
        }
        await runKanbanAction(task.id, action, ctx);
      } catch (error) {
        toastApiError(error);
      } finally {
        setBusyTaskId(null);
      }
    },
    [busyTaskId, loadDetail, openActionWindow, openCard, refreshAfterMutation],
  );

  /** Нажатие пункта из выпадающего меню split-кнопки на карточке канбана (#438). */
  const runSecondaryAction = useCallback(
    async (task: TaskListItem, item: KanbanSecondaryItem) => {
      if (busyTaskId === task.id) return;
      setBusyTaskId(task.id);
      const ctx = {
        loadDetail,
        openWindow: openActionWindow,
        openBlockedDialog: setBlockedDialog,
        refresh: refreshAfterMutation,
      };
      try {
        if (item.kind === 'transition') {
          await runKanbanTransition(task.id, item.transition, ctx);
        } else {
          await runKanbanAction(task.id, item.action, ctx);
        }
      } catch (error) {
        toastApiError(error);
      } finally {
        setBusyTaskId(null);
      }
    },
    [busyTaskId, loadDetail, openActionWindow, refreshAfterMutation],
  );

  const closeWindow = () => {
    if (windowState?.kind === 'transition' && windowState.dnd) {
      windowState.dnd.onError();
      windowState.dnd.onSettled();
    }
    setWindowState(null);
    setWindowError(null);
  };

  const submitWindow = async (body: ExecuteTransitionBody | ExecuteActionBody) => {
    if (!windowState || windowSubmitting) return;
    setWindowSubmitting(true);
    setWindowError(null);
    try {
      if (windowState.kind === 'transition') {
        await api<ExecuteTransitionResult>(
          `/tasks/${windowState.task.id}/transitions/${windowState.transition.id}`,
          { method: 'POST', body },
        );
        windowState.dnd?.onSettled();
      } else {
        await api(`/tasks/${windowState.task.id}/actions/${windowState.action.id}/press`, {
          method: 'POST',
          body,
        });
        toast.success(ui.tasks.actionDone);
      }
      refreshAfterMutation(windowState.task.id);
      setWindowState(null);
    } catch (error) {
      setWindowError(transitionWindowError(error));
    } finally {
      setWindowSubmitting(false);
    }
  };

  const closeBlockedDialog = () => {
    if (blockedDialog?.dnd) {
      blockedDialog.dnd.onError();
      blockedDialog.dnd.onSettled();
    }
    setBlockedDialog(null);
  };

  const overrideBlocked = async (vars: { override?: boolean; reason?: string }) => {
    if (!blockedDialog || blockedSubmitting) return;
    setBlockedSubmitting(true);
    try {
      await api<ExecuteTransitionResult>(
        `/tasks/${blockedDialog.task.id}/transitions/${blockedDialog.transition.id}`,
        { method: 'POST', body: vars },
      );
      blockedDialog.dnd?.onSettled();
      refreshAfterMutation(blockedDialog.task.id);
      setBlockedDialog(null);
    } catch (error) {
      toastApiError(error);
    } finally {
      setBlockedSubmitting(false);
    }
  };

  const cancelTargetPicker = () => {
    if (!targetPicker) return;
    targetPicker.dnd.onError();
    targetPicker.dnd.onSettled();
    setTargetPicker(null);
  };

  const pickTargetStage = (picked: TargetPickerState, stageId: string) => {
    setTargetPicker(null);
    void executeStageMove(picked.task, stageId, picked.index, picked.dnd, picked.fromStageId);
  };

  const dialogs = (
    <KanbanActionOverlays
      windowState={windowState}
      windowSubmitting={windowSubmitting}
      windowError={windowError}
      blockedDialog={blockedDialog}
      blockedSubmitting={blockedSubmitting}
      targetPicker={targetPicker}
      definitions={definitions ?? []}
      onCloseWindow={closeWindow}
      onSubmitWindow={(body) => void submitWindow(body)}
      onCloseBlockedDialog={closeBlockedDialog}
      onOverrideBlocked={(vars) => void overrideBlocked(vars)}
      onCancelTargetPicker={cancelTargetPicker}
      onPickTargetStage={pickTargetStage}
    />
  );

  return { busyTaskId, handleBoardMove, runPrimaryAction, runSecondaryAction, dialogs };
}
