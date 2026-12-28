import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useRef } from 'react';
import type {
  ExecuteActionBody,
  ExecuteTransitionBody,
  ExecuteTransitionResult,
  TaskDetail,
  TaskListItem,
  TaskStage,
  WorkflowAction,
  WorkflowTransition,
  TransitionBlockReason,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { toast } from 'sonner';

import { api, ApiError } from '../../../shared/api-client.js';
import { markFreshFromMutation } from '../../../shared/api/fresh-from-mutation.js';
import { projectsKeys } from '../../../shared/api/projects-list.js';
import {
  invalidateKanbanColumnsHolding,
  invalidateNow,
  invalidateParentTaskGates,
  stampRecentInvalidation,
} from '../../../shared/api/task-invalidate.js';
import { mapTaskInPages, tasksKeys } from '../../../shared/api/tasks-keys.js';
import {
  isNumberConfirmCancelled,
  withEmptyNumberConfirm,
} from '../../../shared/custom-fields/number-confirm.js';
import { clearStoppedTimerOnLeaveActive } from '../../../shared/tasks/task-timer-live.js';
import { transitionErrorText } from '../../../shared/tasks/transition-error.js';
import { toastStepFailure } from '../../../shared/workflow/step-failure.js';

export { gateReasonsText, transitionErrorText } from '../../../shared/tasks/transition-error.js';

/** Доступные текущему пользователю переходы маршрута (ADR-0020): кнопки бара
 *  и список поля «Стадия» — сервер решает, кому какие (условия «кто»).
 *  Свежесть держат ответ кнопки и WS-события — без рефетча на каждый маунт. */
export function useWorkflowTransitions(taskId: string) {
  return useQuery({
    queryKey: tasksKeys.transitions(taskId),
    queryFn: () => api<WorkflowTransition[]>(`/tasks/${taskId}/transitions`),
    staleTime: 30_000,
  });
}

/** Доступные текущему пользователю действия без смены статуса (#633):
 *  кнопки панели процесса, которые пишут журнал, но не меняют стадию. */
export function useWorkflowActions(taskId: string) {
  return useQuery({
    queryKey: tasksKeys.actions(taskId),
    queryFn: () => api<WorkflowAction[]>(`/tasks/${taskId}/actions`),
    staleTime: 30_000,
  });
}

/** Нажатие действия (#633): пессимистично (окно может собирать данные),
 *  затем тост и обновление журнала/кнопок. Стадия не меняется — патч задачи
 *  только из ответа сервера. */
export function usePressAction(taskId: string) {
  const queryClient = useQueryClient();
  const idempotencyKey = useRef<string | null>(null);
  return useMutation({
    // Пустое поле в номере (CTR-04): окно «Выдать так / Вернуться» и повтор с новым ключом.
    mutationFn: (vars: { action: WorkflowAction; body: ExecuteActionBody }) =>
      withEmptyNumberConfirm((confirmed) => {
        if (confirmed) idempotencyKey.current = crypto.randomUUID();
        idempotencyKey.current ??= crypto.randomUUID();
        return api<ExecuteTransitionResult>(`/tasks/${taskId}/actions/${vars.action.id}/press`, {
          method: 'POST',
          body: confirmed ? { ...vars.body, confirmEmptyNumberParts: true } : vars.body,
          idempotencyKey: idempotencyKey.current,
        });
      }),
    onSuccess: (result) => {
      idempotencyKey.current = null;
      markFreshFromMutation(taskId);
      patchTask(queryClient, taskId, result.task);
      queryClient.setQueryData(tasksKeys.transitions(taskId), result.transitions);
      clearStoppedTimerOnLeaveActive(queryClient, taskId, result.task.stage?.systemState);
      void queryClient.invalidateQueries({ queryKey: tasksKeys.actions(taskId) });
      void queryClient.invalidateQueries({ queryKey: tasksKeys.history(taskId) });
      void queryClient.invalidateQueries({ queryKey: tasksKeys.detail(taskId) });
      void queryClient.invalidateQueries({ queryKey: tasksKeys.timeEntries(taskId) });
      queryClient.removeQueries({ queryKey: ['tasks', 'card-more-actions', taskId] });
      invalidateKanbanColumnsHolding(queryClient, [taskId]);
      const parentId =
        result.task.parentId ??
        queryClient.getQueryData<TaskDetail>(tasksKeys.detail(taskId))?.parentId;
      invalidateParentTaskGates(queryClient, parentId);
      for (const key of [tasksKeys.listPages(), tasksKeys.kanbanAll(), tasksKeys.counters()]) {
        void queryClient.invalidateQueries({ queryKey: key, refetchType: 'none' });
      }
      toast.success(ui.tasks.actionDone);
    },
    onError: (error) => {
      // «Вернуться и заполнить» (CTR-04): ничего не выдано — окно остаётся без тоста.
      if (isNumberConfirmCancelled(error)) return;
      // Окно остаётся открытым: 422/409 показывается внутри, остальное — тостом.
      // Отказ шага (#634) — заголовком и описанием: какую операцию отменили.
      if (!transitionWindowError(error) && !toastStepFailure(error)) {
        toast.error(transitionErrorText(error));
      }
    },
  });
}

/** Стадия-цель кнопки — из самой кнопки (цвет/порядок в DTO): чип меняется
 *  мгновенно и без каталога стадий в кэше. */
function stageOf(t: WorkflowTransition, current: TaskStage): TaskStage {
  return {
    ...current,
    id: t.toStageId,
    name: t.toStageName,
    order: t.toStageOrder,
    systemState: t.toStageState,
    color: t.toStageColor,
    outcome: t.toStageOutcome,
  };
}

/** Патч задачи в детальном кэше и всех списках/канбанах. */
export function patchTask(queryClient: QueryClient, taskId: string, patch: Partial<TaskListItem>) {
  queryClient.setQueryData<TaskDetail>(tasksKeys.detail(taskId), (prev) =>
    prev ? { ...prev, ...patch } : prev,
  );
  queryClient.setQueriesData({ queryKey: tasksKeys.listPages() }, (data) =>
    mapTaskInPages(data as Parameters<typeof mapTaskInPages>[0], taskId, (t) => ({
      ...t,
      ...patch,
    })),
  );
}

/** Ошибка окна перехода для показа внутри окна (422 — недостающие разделы,
 *  409 — причины гейтов). Остальное — тостом, окно остаётся открытым. */
export function transitionWindowError(
  error: unknown,
): { missing?: string[]; reasons?: TransitionBlockReason[] } | null {
  if (!(error instanceof ApiError)) return null;
  const missing = error.details?.missing;
  const reasons = error.details?.reasons;
  if (error.code === 'WORKFLOW_TRANSITION_FORM_INVALID' && Array.isArray(missing)) {
    return { missing: missing.filter((m): m is string => typeof m === 'string') };
  }
  if (error.code === 'WORKFLOW_TRANSITION_BLOCKED' && Array.isArray(reasons)) {
    return { reasons: reasons as TransitionBlockReason[] };
  }
  return null;
}

/**
 * Выполнение перехода из окна (#380, Р7): ПЕССИМИСТИЧНАЯ отправка — без
 * `onMutate`; окно ждёт ответа сервера. Окно собирает данные, решает сервер:
 * оптимистичное закрытие с последующей ошибкой потеряло бы ввод. Один
 * `Idempotency-Key` на попытку (ref): повтор после обрыва сети не задвоит
 * запись времени, ревизию итога и строку журнала.
 */
export function useSubmitTransitionWindow(taskId: string) {
  const queryClient = useQueryClient();
  const idempotencyKey = useRef<string | null>(null);
  return useMutation({
    // Пустое поле в номере (#630): окно «Выдать так / Вернуться»; повтор с
    // подтверждением — НОВОЙ попыткой (первая ничего не изменила — 409), со
    // своим ключом: иначе сервер вернул бы запомненный отказ.
    mutationFn: (vars: { transition: WorkflowTransition; body: ExecuteTransitionBody }) =>
      withEmptyNumberConfirm((confirmed) => {
        if (confirmed) idempotencyKey.current = crypto.randomUUID();
        idempotencyKey.current ??= crypto.randomUUID();
        return api<ExecuteTransitionResult>(`/tasks/${taskId}/transitions/${vars.transition.id}`, {
          method: 'POST',
          body: confirmed ? { ...vars.body, confirmEmptyNumberParts: true } : vars.body,
          idempotencyKey: idempotencyKey.current,
        });
      }),
    onSuccess: (result) => {
      idempotencyKey.current = null;
      markFreshFromMutation(taskId);
      patchTask(queryClient, taskId, result.task);
      queryClient.setQueryData(tasksKeys.transitions(taskId), result.transitions);
      clearStoppedTimerOnLeaveActive(queryClient, taskId, result.task.stage?.systemState);
      // Действия зависят от статуса (аудит Б1): после перехода панель обязана
      // показать кнопки нового статуса, а не старого до истечения staleTime.
      void queryClient.invalidateQueries({ queryKey: tasksKeys.actions(taskId) });
      void queryClient.invalidateQueries({ queryKey: tasksKeys.history(taskId) });
      void queryClient.invalidateQueries({ queryKey: tasksKeys.detail(taskId) });
      void queryClient.invalidateQueries({ queryKey: tasksKeys.timeEntries(taskId) });
      void queryClient.invalidateQueries({ queryKey: tasksKeys.transitions(taskId) });
      queryClient.removeQueries({ queryKey: ['tasks', 'card-more-actions', taskId] });
      invalidateKanbanColumnsHolding(queryClient, [taskId], result.task.stage);
      const parentId =
        result.task.parentId ??
        queryClient.getQueryData<TaskDetail>(tasksKeys.detail(taskId))?.parentId;
      invalidateParentTaskGates(queryClient, parentId);
      // Агрегаты узлов дерева (#467): прогресс/часы/сроки пересчитываются
      // сервером на чтение — дерево перезапрашивается сразу, не по WS-эху.
      void queryClient.invalidateQueries({ queryKey: projectsKeys.structures() });
      for (const key of [
        tasksKeys.listPages(),
        tasksKeys.kanbanAll(),
        tasksKeys.counters(),
        projectsKeys.externalTaskMembersAll(),
        projectsKeys.membersAll(),
      ]) {
        void queryClient.invalidateQueries({ queryKey: key, refetchType: 'none' });
      }
    },
    onError: (error) => {
      // Окно остаётся открытым: 422/409 показывает строки внутри, остальное —
      // тостом. Ключ попытки не сбрасываем — повтор идёт с тем же ключом.
      // «Вернуться и заполнить» — молча: окно с введённым остаётся.
      if (isNumberConfirmCancelled(error)) return;
      if (!transitionWindowError(error) && !toastStepFailure(error)) {
        toast.error(transitionErrorText(error));
      }
    },
  });
}

/** Выполнение перехода (I4): чип стадии и строка журнала меняются сразу;
 *  ответ сервера несёт строку задачи и НОВЫЕ кнопки — панель процесса
 *  обновляется одним ходом, без повторного GET. Доски/счётчики догоняет
 *  WS-эхо события (один пакет); здесь они только помечаются устаревшими. */
export function useExecuteTransition(taskId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    // Пустое поле в номере (#630) — окно «Выдать так / Вернуться» и повтор.
    mutationFn: (vars: { transition: WorkflowTransition; override?: boolean; reason?: string }) =>
      withEmptyNumberConfirm((confirmed) =>
        api<ExecuteTransitionResult>(`/tasks/${taskId}/transitions/${vars.transition.id}`, {
          method: 'POST',
          body: {
            override: vars.override,
            reason: vars.reason,
            ...(confirmed ? { confirmEmptyNumberParts: true as const } : {}),
          },
        }),
      ),
    onMutate: async ({ transition }) => {
      // Переходы ставим свежими до ответа, а `detail` перечитаем после ответа (#1452),
      // чтобы подтянуть stageReadOnlyKeys, fieldLocks, press, subtasks и access новой стадии.
      stampRecentInvalidation(tasksKeys.transitions(taskId));
      await queryClient.cancelQueries({ queryKey: tasksKeys.detail(taskId) });
      const previous = queryClient.getQueryData<TaskDetail>(tasksKeys.detail(taskId));
      if (previous) patchTask(queryClient, taskId, { stage: stageOf(transition, previous.stage) });
      return { previous };
    },
    onSuccess: (result) => {
      stampRecentInvalidation(tasksKeys.transitions(taskId));
      patchTask(queryClient, taskId, result.task);
      queryClient.setQueryData(tasksKeys.transitions(taskId), result.transitions);
      clearStoppedTimerOnLeaveActive(queryClient, taskId, result.task.stage?.systemState);
      // Перечитываем деталь и историю сразу (с меткой recently, чтобы WS-эхо не дублировало):
      // `result.task` — TaskListItem, не несёт fieldLocks/press/subtasks/result (#1452).
      void invalidateNow(queryClient, tasksKeys.detail(taskId));
      void invalidateNow(queryClient, tasksKeys.history(taskId));
      // Действия нового статуса (аудит Б1): кэш старого статуса сбрасывается
      // сразу — иначе в панели остаются кнопки, которых уже нет.
      void queryClient.invalidateQueries({ queryKey: tasksKeys.actions(taskId) });
      queryClient.removeQueries({ queryKey: ['tasks', 'card-more-actions', taskId] });
      invalidateKanbanColumnsHolding(queryClient, [taskId], result.task.stage);
      const parentId =
        result.task.parentId ??
        queryClient.getQueryData<TaskDetail>(tasksKeys.detail(taskId))?.parentId;
      invalidateParentTaskGates(queryClient, parentId);
      // Тост с номером — письменный паттерн (#630, Р6): «Присвоен номер …».
      const numbers = result.assignedNumbers ?? [];
      if (numbers.length > 0) {
        const label =
          numbers.length === 1 ? ui.tasks.assignedNumberToast : ui.tasks.assignedNumbersToast;
        toast.success(`${label} ${numbers.map((entry) => entry.display).join(' · ')}`);
      }
    },
    onError: (error, _vars, context) => {
      if (context?.previous) patchTask(queryClient, taskId, { stage: context.previous.stage });
      // «Вернуться и заполнить» (#630): ничего не выдано — без тоста.
      if (!isNumberConfirmCancelled(error) && !toastStepFailure(error)) {
        toast.error(transitionErrorText(error));
      }
    },
    onSettled: (_result, error) => {
      if (error) {
        void queryClient.invalidateQueries({ queryKey: tasksKeys.detail(taskId) });
        void queryClient.invalidateQueries({ queryKey: tasksKeys.transitions(taskId) });
      }
      // Без немедленного рефетча: активные доски и журнал перезапросит
      // WS-эхо одним пакетом, остальное — при следующем открытии.
      for (const key of [
        tasksKeys.listPages(),
        tasksKeys.kanbanAll(),
        tasksKeys.counters(),
        projectsKeys.externalTaskMembersAll(),
        projectsKeys.membersAll(),
      ]) {
        void queryClient.invalidateQueries({ queryKey: key, refetchType: 'none' });
      }
      // Дерево структуры (#467) — сразу: прогресс узла обязан обновиться без
      // перезагрузки страницы, даже если WS-эхо задержалось.
      void queryClient.invalidateQueries({ queryKey: projectsKeys.structures() });
    },
  });
}
