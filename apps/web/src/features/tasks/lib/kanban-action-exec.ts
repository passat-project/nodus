import { toast } from 'sonner';
import {
  splitTransitionBlockers,
  ui,
  type ExecuteActionBody,
  type ExecuteTransitionBody,
  type ExecuteTransitionResult,
  type TaskDetail,
  type TaskListItem,
  type WorkflowAction,
  type WorkflowTransition,
} from '@nodus/contracts';

import { api } from '../../../shared/api-client.js';
import { toastApiError } from '../../../shared/api/error-toast.js';
import { withEmptyNumberConfirm } from '../../../shared/custom-fields/number-confirm.js';
import { gateReasonsText } from '../../../shared/tasks/transition-error.js';
import { routeTransition } from '../../../shared/workflow/transition-window/window-can-unblock.js';
import type {
  BlockedDialogState,
  MoveCallbacks,
  PendingWindowState,
} from '../components/kanban-action-overlays.js';

/** Зависимости для выполнения перехода или действия карточки канбана (#438). */
export interface KanbanExecContext {
  loadDetail: (taskId: string) => Promise<TaskDetail>;
  openWindow: (state: PendingWindowState) => void;
  openBlockedDialog: (state: BlockedDialogState) => void;
  refresh: (taskId: string, knownParentId?: string | null) => void;
}

/** Перенос карточки канбана (DnD) в конкретную стадию маршрута (#438). */
export async function runKanbanStageMove(
  task: TaskListItem,
  targetStageId: string,
  index: number,
  dnd: MoveCallbacks,
  ctx: KanbanExecContext,
  fromStageId?: string,
): Promise<void> {
  // Перестановка внутри той же стадии — обычный PATCH stageOrder.
  // Сравниваем с исходной стадией до оптимистичного перемещения (`fromStageId`),
  // иначе `task.stage.id` из обновлённого `board.items` уже равен `targetStageId`.
  const originStageId = fromStageId ?? task.stage.id;
  if (originStageId === targetStageId) {
    try {
      await api(`/tasks/${task.id}`, { method: 'PATCH', body: { stageId: targetStageId, index } });
      ctx.refresh(task.id);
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
    const detail = await ctx.loadDetail(task.id);
    const route = routeTransition(match, detail.access);
    const pressReturn = Boolean(
      detail.press?.completed &&
      detail.press.entries.length > 0 &&
      match.toStageId === detail.press.stageId,
    );
    const needsWindow =
      route === 'window' ||
      pressReturn ||
      Boolean(match.form?.enabled) ||
      (match.stepInputs?.length ?? 0) > 0;
    if (needsWindow) {
      ctx.openWindow({ kind: 'transition', task: detail, transition: match, dnd });
      return;
    }
    if (match.blockedBy.length > 0) {
      ctx.openBlockedDialog({ task: detail, transition: match, dnd });
      return;
    }
    await api<ExecuteTransitionResult>(`/tasks/${task.id}/transitions/${match.id}`, {
      method: 'POST',
      body: {},
    });
    ctx.refresh(task.id);
    dnd.onSettled();
  } catch (error) {
    toastApiError(error);
    dnd.onError();
    dnd.onSettled();
  }
}

/** Выполняет переход карточки: открывает окно при необходимости, диалог причин/обхода при блокировке без формы, иначе шлёт POST. */
export async function runKanbanTransition(
  taskId: string,
  transition: WorkflowTransition,
  ctx: KanbanExecContext,
): Promise<void> {
  const detail = await ctx.loadDetail(taskId);
  const route = routeTransition(transition, detail.access);
  // Возврат в статус с завершённым коллективным сбором открывает выбор участников (#434, #1441).
  const pressReturn = Boolean(
    detail.press?.completed &&
    detail.press.entries.length > 0 &&
    transition.toStageId === detail.press.stageId,
  );
  const needsWindow =
    route === 'window' ||
    pressReturn ||
    Boolean(transition.form?.enabled) ||
    (transition.stepInputs?.length ?? 0) > 0;
  if (needsWindow) {
    ctx.openWindow({ kind: 'transition', task: detail, transition });
    return;
  }
  if (transition.blockedBy.length > 0) {
    ctx.openBlockedDialog({ task: detail, transition });
    return;
  }
  await api<ExecuteTransitionResult>(`/tasks/${taskId}/transitions/${transition.id}`, {
    method: 'POST',
    body: {},
  });
  ctx.refresh(taskId);
}

/** Выполняет действие без смены статуса на карточке канбана: открывает окно, шлёт POST или показывает блокировку. */
export async function runKanbanAction(
  taskId: string,
  action: WorkflowAction,
  ctx: KanbanExecContext,
): Promise<void> {
  const needsWindow = Boolean(action.form?.enabled) || (action.stepInputs?.length ?? 0) > 0;
  if (needsWindow) {
    const detail = await ctx.loadDetail(taskId);
    ctx.openWindow({ kind: 'action', task: detail, action });
    return;
  }
  if (action.blockedBy.length > 0) {
    // Действие без явной формы, но с вводными гейтами открывает окно по effectiveWindowSections (#1441),
    // а при праве обхода администратора — окно подтверждения с причиной (#1449).
    const detail = await ctx.loadDetail(taskId);
    const { windowFixable, external } = splitTransitionBlockers(action.blockedBy, detail.access);
    if ((windowFixable.length > 0 && external.length === 0) || action.canOverride) {
      ctx.openWindow({ kind: 'action', task: detail, action });
      return;
    }
    toast.error(
      `${ui.tasks.processBlockedMissing} ${gateReasonsText(external.length > 0 ? external : action.blockedBy)}`,
    );
    return;
  }
  await api(`/tasks/${taskId}/actions/${action.id}/press`, { method: 'POST', body: {} });
  toast.success(ui.tasks.actionDone);
  ctx.refresh(taskId);
}

/** Отправка окна перехода или действия с канбана с подтверждением пустых сегментов номера (#1452). */
export async function submitKanbanWindowRequest(
  windowState: PendingWindowState,
  body: ExecuteTransitionBody | ExecuteActionBody,
): Promise<void> {
  if (windowState.kind === 'transition') {
    await withEmptyNumberConfirm((confirmed) =>
      api<ExecuteTransitionResult>(
        `/tasks/${windowState.task.id}/transitions/${windowState.transition.id}`,
        { method: 'POST', body: confirmed ? { ...body, confirmEmptyNumberParts: true } : body },
      ),
    );
    windowState.dnd?.onSettled();
    return;
  }
  await withEmptyNumberConfirm((confirmed) =>
    api(`/tasks/${windowState.task.id}/actions/${windowState.action.id}/press`, {
      method: 'POST',
      body: confirmed ? { ...body, confirmEmptyNumberParts: true } : body,
    }),
  );
  toast.success(ui.tasks.actionDone);
}

/** Прямой клик главной кнопки карточки канбана (переход или действие) с поддержкой `NUMBER_SEGMENT_EMPTY` (#1452). */
export async function runKanbanPrimaryAction(
  task: TaskListItem,
  ctx: KanbanExecContext,
): Promise<void> {
  const primary = task.primaryAction;
  if (!primary || primary.kind === 'press') return;
  if (primary.kind === 'transition') {
    if (!primary.needsForm && !primary.blocked) {
      await withEmptyNumberConfirm((confirmed) =>
        api<ExecuteTransitionResult>(`/tasks/${task.id}/transitions/${primary.id}`, {
          method: 'POST',
          body: confirmed ? { confirmEmptyNumberParts: true } : {},
        }),
      );
      ctx.refresh(task.id, task.parentId);
      return;
    }
    const transitions = await api<WorkflowTransition[]>(`/tasks/${task.id}/transitions`);
    const transition = transitions.find((t) => t.id === primary.id);
    if (!transition) {
      ctx.refresh(task.id, task.parentId);
      return;
    }
    await runKanbanTransition(task.id, transition, ctx);
    return;
  }
  if (!primary.needsForm && !primary.blocked) {
    await withEmptyNumberConfirm((confirmed) =>
      api(`/tasks/${task.id}/actions/${primary.id}/press`, {
        method: 'POST',
        body: confirmed ? { confirmEmptyNumberParts: true } : {},
      }),
    );
    toast.success(ui.tasks.actionDone);
    ctx.refresh(task.id, task.parentId);
    return;
  }
  const actions = await api<WorkflowAction[]>(`/tasks/${task.id}/actions`);
  const action = actions.find((a) => a.id === primary.id);
  if (!action) {
    ctx.refresh(task.id, task.parentId);
    return;
  }
  await runKanbanAction(task.id, action, ctx);
}
