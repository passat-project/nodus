import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  TaskDetail,
  TaskListItem,
  WorkflowAction,
  WorkflowTransition,
} from '@nodus/contracts';
import { toast } from 'sonner';

import { api } from '../../../shared/api-client.js';
import type { PendingWindowState } from '../components/kanban-action-overlays.js';
import {
  runKanbanAction,
  runKanbanPrimaryAction,
  submitKanbanWindowRequest,
  type KanbanExecContext,
} from './kanban-action-exec.js';

vi.mock('../../../shared/api-client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../shared/api-client.js')>();
  return { ...actual, api: vi.fn() };
});
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('../../../shared/custom-fields/number-confirm.js', () => ({
  withEmptyNumberConfirm: (fn: (confirmed: boolean) => Promise<unknown>) => fn(false),
}));

const apiMock = vi.mocked(api);

const TASK_BASE = {
  id: 'task-1',
  parentId: 'parent-1',
  title: 'Задача',
  primaryAction: null,
} as unknown as TaskListItem;

const DETAIL_STUB = {
  id: 'task-1',
  parentId: 'parent-1',
  access: { canEdit: true, canLogTime: true, canCheck: true },
} as unknown as TaskDetail;

const makeCtx = (): KanbanExecContext => ({
  loadDetail: vi.fn(async () => DETAIL_STUB),
  openWindow: vi.fn(),
  openBlockedDialog: vi.fn(),
  refresh: vi.fn(),
});

describe('kanban-action-exec — submitKanbanWindowRequest и runKanbanPrimaryAction (#1452)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('submitKanbanWindowRequest отправляет действие без смены статуса и показывает тост', async () => {
    apiMock.mockResolvedValueOnce({ ok: true });
    const windowState: PendingWindowState = {
      kind: 'action',
      task: DETAIL_STUB,
      action: { id: 'act-1', name: 'Отметить' } as WorkflowAction,
    };

    await submitKanbanWindowRequest(windowState, { form: { comment: 'Ок' } });
    expect(apiMock).toHaveBeenCalledWith(
      '/tasks/task-1/actions/act-1/press',
      expect.objectContaining({ method: 'POST', body: { form: { comment: 'Ок' } } }),
    );
    expect(toast.success).toHaveBeenCalledTimes(1);
  });

  it('runKanbanAction открывает TransitionWindow на действии без формы с внешним блокером для админа (#1449)', async () => {
    const ctx = makeCtx();
    const blockedOverrideAction = {
      id: 'act-override',
      name: 'Завершить принудительно',
      form: null,
      blockedBy: [{ kind: 'no_open_subtasks', count: 2 }],
      validators: [],
      canOverride: true,
    } as unknown as WorkflowAction;

    await runKanbanAction('task-1', blockedOverrideAction, ctx);
    expect(ctx.openWindow).toHaveBeenCalledWith({
      kind: 'action',
      task: DETAIL_STUB,
      action: blockedOverrideAction,
    });
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('runKanbanPrimaryAction: переход с формой и отсутствующий переход делают refresh с parentId', async () => {
    const ctx = makeCtx();
    const transition = {
      id: 'tr-1',
      name: 'Завершить',
      form: { enabled: true, sections: [] },
      blockedBy: [],
      validators: [],
    } as unknown as WorkflowTransition;

    apiMock.mockResolvedValueOnce([transition]);
    await runKanbanPrimaryAction(
      {
        ...TASK_BASE,
        primaryAction: {
          kind: 'transition',
          id: 'tr-1',
          name: 'Завершить',
          needsForm: true,
          blocked: false,
        } as never,
      },
      ctx,
    );
    expect(ctx.openWindow).toHaveBeenCalledTimes(1);

    apiMock.mockResolvedValueOnce([]);
    await runKanbanPrimaryAction(
      {
        ...TASK_BASE,
        primaryAction: {
          kind: 'transition',
          id: 'tr-missing',
          name: 'Устаревший',
          needsForm: true,
          blocked: false,
        } as never,
      },
      ctx,
    );
    expect(ctx.refresh).toHaveBeenCalledWith('task-1', 'parent-1');
  });

  it('runKanbanPrimaryAction: действие с формой и исчезнувшее действие обрабатываются корректно', async () => {
    const ctx = makeCtx();
    const action = {
      id: 'act-2',
      name: 'Заполнить',
      form: { enabled: true, sections: [] },
      blockedBy: [],
      validators: [],
    } as unknown as WorkflowAction;

    apiMock.mockResolvedValueOnce([action]);
    await runKanbanPrimaryAction(
      {
        ...TASK_BASE,
        primaryAction: {
          kind: 'action',
          id: 'act-2',
          name: 'Заполнить',
          needsForm: true,
          blocked: false,
        } as never,
      },
      ctx,
    );
    expect(ctx.openWindow).toHaveBeenCalledTimes(1);

    apiMock.mockResolvedValueOnce([]);
    await runKanbanPrimaryAction(
      {
        ...TASK_BASE,
        primaryAction: {
          kind: 'action',
          id: 'act-gone',
          name: 'Исчезшее',
          needsForm: true,
          blocked: false,
        } as never,
      },
      ctx,
    );
    expect(ctx.refresh).toHaveBeenCalledWith('task-1', 'parent-1');
  });
});
