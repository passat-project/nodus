import { toast } from 'sonner';
import {
  ui,
  type ExecuteTransitionResult,
  type TaskDetail,
  type WorkflowAction,
  type WorkflowTransition,
} from '@nodus/contracts';

import { api } from '../../../shared/api-client.js';
import { gateReasonsText } from '../../../shared/tasks/transition-error.js';
import { routeTransition } from '../../../shared/workflow/transition-window/window-can-unblock.js';
import type { PendingWindowState } from '../components/kanban-action-overlays.js';

/** Зависимости для выполнения перехода или действия карточки канбана (#438). */
export interface KanbanExecContext {
  loadDetail: (taskId: string) => Promise<TaskDetail>;
  openWindow: (state: PendingWindowState) => void;
  refresh: (taskId: string) => void;
}

/** Выполняет переход карточки: открывает окно при необходимости, иначе шлёт POST или показывает причину блокировки. */
export async function runKanbanTransition(
  taskId: string,
  transition: WorkflowTransition,
  ctx: KanbanExecContext,
): Promise<void> {
  const detail = await ctx.loadDetail(taskId);
  const route = routeTransition(transition, detail.access);
  const needsWindow =
    route === 'window' ||
    Boolean(transition.form?.enabled) ||
    (transition.stepInputs?.length ?? 0) > 0;
  if (needsWindow) {
    ctx.openWindow({ kind: 'transition', task: detail, transition });
    return;
  }
  if (transition.blockedBy.length > 0) {
    toast.error(`${ui.tasks.processBlockedMissing} ${gateReasonsText(transition.blockedBy)}`);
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
    toast.error(`${ui.tasks.processBlockedMissing} ${gateReasonsText(action.blockedBy)}`);
    return;
  }
  await api(`/tasks/${taskId}/actions/${action.id}/press`, { method: 'POST', body: {} });
  toast.success(ui.tasks.actionDone);
  ctx.refresh(taskId);
}
