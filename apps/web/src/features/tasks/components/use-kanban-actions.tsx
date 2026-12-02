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
import { gateReasonsText } from '../../../shared/tasks/transition-error.js';
import { type TransitionWindowError } from '../../../shared/workflow/transition-window/transition-window.js';
import { routeTransition } from '../../../shared/workflow/transition-window/window-can-unblock.js';
import { transitionWindowError } from '../api/transitions-api.js';
import {
  KanbanActionOverlays,
  type MoveCallbacks,
  type PendingWindowState,
  type TargetPickerState,
} from './kanban-action-overlays.js';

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
  const [targetPicker, setTargetPicker] = useState<TargetPickerState | null>(null);

  const refreshAfterMutation = useCallback(
    (taskId: string) => {
      invalidateAfterTaskMutation(queryClient, taskId);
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

  /** Выполнить переход к конкретной стадии (используется DnD). */
  const executeStageMove = useCallback(
    async (task: TaskListItem, targetStageId: string, index: number, dnd: MoveCallbacks) => {
      // Перестановка внутри той же стадии — обычный PATCH stageOrder.
      if (task.stage.id === targetStageId) {
        try {
          await api(`/tasks/${task.id}`, {
            method: 'PATCH',
            body: { stageId: targetStageId, index },
          });
          refreshAfterMutation(task.id);
        } catch (error) {
          toastApiError(error);
          dnd.onError();
        } finally {
          dnd.onSettled();
        }
        return;
      }

      try {
        const transitions = await api<WorkflowTransition[]>(`/tasks/${task.id}/transitions`);
        const match =
          transitions.find((t) => t.toStageId === targetStageId && t.blockedBy.length === 0) ??
          transitions.find((t) => t.toStageId === targetStageId);
        if (!match) {
          toast.error(ui.tasks.dropNotAllowed);
          dnd.onError();
          dnd.onSettled();
          return;
        }
        const detail = await loadDetail(task.id);
        const route = routeTransition(match, detail.access);
        const pressReturn = Boolean(
          detail.press?.completed &&
          detail.press.entries.length > 0 &&
          match.toStageId === detail.press.stageId,
        );
        if (route === 'window' || pressReturn) {
          setWindowError(null);
          setWindowState({ kind: 'transition', task: detail, transition: match, dnd });
          return;
        }
        if (match.blockedBy.length > 0) {
          toast.error(`${ui.tasks.processBlockedMissing} ${gateReasonsText(match.blockedBy)}`);
          dnd.onError();
          dnd.onSettled();
          return;
        }
        await api<ExecuteTransitionResult>(`/tasks/${task.id}/transitions/${match.id}`, {
          method: 'POST',
          body: {},
        });
        refreshAfterMutation(task.id);
        dnd.onSettled();
      } catch (error) {
        toastApiError(error);
        dnd.onError();
        dnd.onSettled();
      }
    },
    [loadDetail, refreshAfterMutation],
  );

  /** Обработчик `onMove` для `useKanbanBoard`. */
  const handleBoardMove = useCallback(
    (
      task: TaskListItem | undefined,
      vars: { taskId: string; stageId: string; index: number },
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
        setTargetPicker({ task, stages: candidates, index: vars.index, dnd: opts });
        return;
      }
      void executeStageMove(task, candidates[0]!.id, vars.index, opts);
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
          const [detail, transitions] = await Promise.all([
            loadDetail(task.id),
            api<WorkflowTransition[]>(`/tasks/${task.id}/transitions`),
          ]);
          const transition = transitions.find((t) => t.id === primary.id);
          if (!transition) {
            refreshAfterMutation(task.id);
            return;
          }
          const route = routeTransition(transition, detail.access);
          if (route === 'window' || primary.needsForm) {
            setWindowError(null);
            setWindowState({ kind: 'transition', task: detail, transition });
          } else if (transition.blockedBy.length > 0) {
            toast.error(
              `${ui.tasks.processBlockedMissing} ${gateReasonsText(transition.blockedBy)}`,
            );
          } else {
            await api<ExecuteTransitionResult>(`/tasks/${task.id}/transitions/${transition.id}`, {
              method: 'POST',
              body: {},
            });
            refreshAfterMutation(task.id);
          }
          return;
        }

        // Действие без смены статуса (`kind === 'action'`).
        if (!primary.needsForm && !primary.blocked) {
          await api(`/tasks/${task.id}/actions/${primary.id}/press`, { method: 'POST', body: {} });
          toast.success(ui.tasks.actionDone);
          refreshAfterMutation(task.id);
          return;
        }
        const [detail, actions] = await Promise.all([
          loadDetail(task.id),
          api<WorkflowAction[]>(`/tasks/${task.id}/actions`),
        ]);
        const action = actions.find((a) => a.id === primary.id);
        if (!action) {
          refreshAfterMutation(task.id);
          return;
        }
        if (action.form || (action.stepInputs?.length ?? 0) > 0) {
          setWindowError(null);
          setWindowState({ kind: 'action', task: detail, action });
        } else if (action.blockedBy.length > 0) {
          toast.error(`${ui.tasks.processBlockedMissing} ${gateReasonsText(action.blockedBy)}`);
        } else {
          await api(`/tasks/${task.id}/actions/${action.id}/press`, { method: 'POST', body: {} });
          toast.success(ui.tasks.actionDone);
          refreshAfterMutation(task.id);
        }
      } catch (error) {
        toastApiError(error);
      } finally {
        setBusyTaskId(null);
      }
    },
    [busyTaskId, loadDetail, openCard, refreshAfterMutation],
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

  const cancelTargetPicker = () => {
    if (!targetPicker) return;
    targetPicker.dnd.onError();
    targetPicker.dnd.onSettled();
    setTargetPicker(null);
  };

  const pickTargetStage = (picked: TargetPickerState, stageId: string) => {
    setTargetPicker(null);
    void executeStageMove(picked.task, stageId, picked.index, picked.dnd);
  };

  const dialogs = (
    <KanbanActionOverlays
      windowState={windowState}
      windowSubmitting={windowSubmitting}
      windowError={windowError}
      targetPicker={targetPicker}
      definitions={definitions ?? []}
      onCloseWindow={closeWindow}
      onSubmitWindow={(body) => void submitWindow(body)}
      onCancelTargetPicker={cancelTargetPicker}
      onPickTargetStage={pickTargetStage}
    />
  );

  return { busyTaskId, handleBoardMove, runPrimaryAction, dialogs };
}
