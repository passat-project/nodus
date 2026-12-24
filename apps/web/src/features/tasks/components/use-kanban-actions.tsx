import { useCallback, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ui,
  type ExecuteActionBody,
  type ExecuteTransitionBody,
  type ExecuteTransitionResult,
  type TaskDetail,
  type TaskListItem,
} from '@nodus/contracts';

import { useOpenCard } from '../../../app/shell/use-card-stack.js';
import { api } from '../../../shared/api-client.js';
import { toastApiError } from '../../../shared/api/error-toast.js';
import {
  invalidateAfterTaskMutation,
  invalidateNow,
  invalidateParentTaskGates,
} from '../../../shared/api/task-invalidate.js';
import { tasksKeys } from '../../../shared/api/tasks-keys.js';
import { isNumberConfirmCancelled } from '../../../shared/custom-fields/number-confirm.js';
import { useCustomFieldDefinitions } from '../../../shared/custom-fields/queries.js';
import {
  targetStagesForTask,
  type MergedKanbanColumn,
} from '../../../shared/lib/board/merged-columns.js';
import { transitionErrorText } from '../../../shared/tasks/transition-error.js';
import { toastStepFailure } from '../../../shared/workflow/step-failure.js';
import { transitionWindowError } from '../api/transitions-api.js';
import {
  runKanbanAction,
  runKanbanPrimaryAction,
  runKanbanStageMove,
  runKanbanTransition,
  submitKanbanWindowRequest,
} from '../lib/kanban-action-exec.js';
import {
  KanbanActionOverlays,
  type MoveCallbacks,
  type TargetPickerState,
} from './kanban-action-overlays.js';
import type { KanbanSecondaryItem } from './kanban-card-more-menu.js';
import { useKanbanOverlayState } from './use-kanban-overlay-state.js';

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
  const [windowSubmitting, setWindowSubmitting] = useState(false);
  const [blockedSubmitting, setBlockedSubmitting] = useState(false);
  const overlays = useKanbanOverlayState();
  const { openWindow, openBlockedDialog, openTargetPicker } = overlays;

  const refreshAfterMutation = useCallback(
    (taskId: string, knownParentId?: string | null) => {
      const parentId =
        knownParentId ?? queryClient.getQueryData<TaskDetail>(tasksKeys.detail(taskId))?.parentId;
      invalidateAfterTaskMutation(queryClient, taskId);
      invalidateParentTaskGates(queryClient, parentId);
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

  /** Общий контекст выполнения быстрых переходов и действий канбана. */
  const execCtx = useMemo(
    () => ({
      loadDetail,
      openWindow,
      openBlockedDialog,
      refresh: refreshAfterMutation,
    }),
    [loadDetail, openWindow, openBlockedDialog, refreshAfterMutation],
  );

  /** Выполнить переход к конкретной стадии (используется DnD). */
  const executeStageMove = useCallback(
    (
      task: TaskListItem,
      targetStageId: string,
      index: number,
      dnd: MoveCallbacks,
      fromStageId?: string,
    ) => runKanbanStageMove(task, targetStageId, index, dnd, execCtx, fromStageId),
    [execCtx],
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
        openTargetPicker({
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
    [columns, executeStageMove, openTargetPicker],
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
      try {
        await runKanbanPrimaryAction(task, execCtx);
      } catch (error) {
        if (!isNumberConfirmCancelled(error) && !toastStepFailure(error)) {
          toastApiError(error);
        }
      } finally {
        setBusyTaskId(null);
      }
    },
    [busyTaskId, execCtx, openCard],
  );

  /** Нажатие пункта из выпадающего меню split-кнопки на карточке канбана (#438). */
  const runSecondaryAction = useCallback(
    async (task: TaskListItem, item: KanbanSecondaryItem) => {
      if (busyTaskId === task.id) return;
      setBusyTaskId(task.id);
      try {
        if (item.kind === 'transition') {
          await runKanbanTransition(task.id, item.transition, execCtx);
        } else {
          await runKanbanAction(task.id, item.action, execCtx);
        }
      } catch (error) {
        toastApiError(error);
      } finally {
        setBusyTaskId(null);
      }
    },
    [busyTaskId, execCtx],
  );

  const submitWindow = async (body: ExecuteTransitionBody | ExecuteActionBody) => {
    const windowState = overlays.windowState;
    if (!windowState || windowSubmitting) return;
    setWindowSubmitting(true);
    overlays.setWindowError(null);
    try {
      await submitKanbanWindowRequest(windowState, body);
      refreshAfterMutation(windowState.task.id, windowState.task.parentId);
      overlays.clearWindow();
    } catch (error) {
      // «Вернуться и заполнить» при пустом сегменте номера — без тоста (#1452).
      if (isNumberConfirmCancelled(error)) return;
      const winErr = transitionWindowError(error);
      if (winErr) {
        overlays.setWindowError(winErr);
      } else if (!toastStepFailure(error)) {
        toast.error(transitionErrorText(error));
      }
    } finally {
      setWindowSubmitting(false);
    }
  };

  const overrideBlocked = async (vars: { override?: boolean; reason?: string }) => {
    const blockedDialog = overlays.blockedDialog;
    if (!blockedDialog || blockedSubmitting) return;
    setBlockedSubmitting(true);
    try {
      await api<ExecuteTransitionResult>(
        `/tasks/${blockedDialog.task.id}/transitions/${blockedDialog.transition.id}`,
        { method: 'POST', body: vars },
      );
      blockedDialog.dnd?.onSettled();
      refreshAfterMutation(blockedDialog.task.id, blockedDialog.task.parentId);
      overlays.clearBlockedDialog();
    } catch (error) {
      toastApiError(error);
    } finally {
      setBlockedSubmitting(false);
    }
  };

  const pickTargetStage = (picked: TargetPickerState, stageId: string) => {
    overlays.clearTargetPicker();
    void executeStageMove(picked.task, stageId, picked.index, picked.dnd, picked.fromStageId);
  };
  const handleOpenTask = (id: string) => openCard({ kind: 'task', id });

  const dialogs = (
    <KanbanActionOverlays
      windowState={overlays.windowState}
      windowSubmitting={windowSubmitting}
      windowError={overlays.windowError}
      blockedDialog={overlays.blockedDialog}
      blockedSubmitting={blockedSubmitting}
      targetPicker={overlays.targetPicker}
      definitions={definitions ?? []}
      onCloseWindow={overlays.closeWindow}
      onSubmitWindow={(body) => void submitWindow(body)}
      onCloseBlockedDialog={overlays.closeBlockedDialog}
      onOverrideBlocked={(vars) => void overrideBlocked(vars)}
      onCancelTargetPicker={overlays.cancelTargetPicker}
      onPickTargetStage={pickTargetStage}
      onOpenTask={handleOpenTask}
    />
  );

  return {
    busyTaskId,
    hasActiveOverlay: overlays.hasActiveOverlay,
    handleBoardMove,
    runPrimaryAction,
    runSecondaryAction,
    dialogs,
  };
}
