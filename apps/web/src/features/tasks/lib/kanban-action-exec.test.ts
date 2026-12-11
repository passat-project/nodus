// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TaskDetail, TaskListItem, WorkflowTransition } from '@nodus/contracts';

const { apiMock, toastErrorMock } = vi.hoisted(() => ({
  apiMock: vi.fn(),
  toastErrorMock: vi.fn(),
}));
vi.mock('../../../shared/api-client.js', () => ({ api: apiMock }));
vi.mock('sonner', () => ({ toast: { error: toastErrorMock, success: vi.fn() } }));

import { runKanbanAction, runKanbanStageMove, runKanbanTransition } from './kanban-action-exec.js';

/** Unit-тесты маршрутизации переходов с канбана (#438): окно, диалог блокировки/обхода, прямой POST. */
afterEach(() => {
  apiMock.mockReset();
  toastErrorMock.mockReset();
});

const DETAIL = {
  id: 'task-1',
  access: { canEdit: true, canLogTime: true, canCheck: true },
} as unknown as TaskDetail;

const baseTransition = (over: Partial<WorkflowTransition> = {}): WorkflowTransition => ({
  id: 'tr-1',
  name: 'Согласовать',
  toStageId: 'st-2',
  toStageName: 'Согласовано',
  toStageColor: 'success',
  toStageOrder: 2,
  toStageState: 'closed',
  toStageOutcome: 'success',
  display: 'primary',
  intent: 'action',
  blockedBy: [],
  canOverride: true,
  validators: [],
  form: null,
  ...over,
});

describe('runKanbanTransition (#438)', () => {
  it('для заблокированного перехода без формы открывает диалог блокировки/обхода вместо тоста', async () => {
    const openWindow = vi.fn();
    const openBlockedDialog = vi.fn();
    const refresh = vi.fn();
    const transition = baseTransition({ blockedBy: [{ kind: 'decider_vacant' }] });

    await runKanbanTransition('task-1', transition, {
      loadDetail: vi.fn().mockResolvedValue(DETAIL),
      openWindow,
      openBlockedDialog,
      refresh,
    });

    expect(openBlockedDialog).toHaveBeenCalledWith({ task: DETAIL, transition });
    expect(openWindow).not.toHaveBeenCalled();
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('для перехода с формой открывает окно перехода (в т.ч. если есть блокировка с обходом)', async () => {
    const openWindow = vi.fn();
    const openBlockedDialog = vi.fn();
    const transition = baseTransition({
      blockedBy: [{ kind: 'decider_vacant' }],
      form: { enabled: true, sections: [{ kind: 'comment', required: true }] },
    });

    await runKanbanTransition('task-1', transition, {
      loadDetail: vi.fn().mockResolvedValue(DETAIL),
      openWindow,
      openBlockedDialog,
      refresh: vi.fn(),
    });

    expect(openWindow).toHaveBeenCalledWith({ kind: 'transition', task: DETAIL, transition });
    expect(openBlockedDialog).not.toHaveBeenCalled();
  });

  it('для свободного перехода без формы сразу отправляет POST и обновляет канбан', async () => {
    apiMock.mockResolvedValue({ ok: true });
    const refresh = vi.fn();
    const transition = baseTransition();

    await runKanbanTransition('task-1', transition, {
      loadDetail: vi.fn().mockResolvedValue(DETAIL),
      openWindow: vi.fn(),
      openBlockedDialog: vi.fn(),
      refresh,
    });

    expect(apiMock).toHaveBeenCalledWith('/tasks/task-1/transitions/tr-1', {
      method: 'POST',
      body: {},
    });
    expect(refresh).toHaveBeenCalledWith('task-1');
  });

  it('открывает окно при возврате в стадию с завершённым коллективным сбором (pressReturn, #1441)', async () => {
    const detailWithPress = {
      ...DETAIL,
      press: {
        stageId: 'st-2',
        completed: true,
        entries: [{ userId: 'u1', displayName: 'Иван', state: 'pressed' }],
      },
    } as unknown as TaskDetail;
    const transition = baseTransition({ toStageId: 'st-2', form: null, blockedBy: [] });
    const openWindow = vi.fn();

    await runKanbanTransition('task-1', transition, {
      loadDetail: vi.fn().mockResolvedValue(detailWithPress),
      openWindow,
      openBlockedDialog: vi.fn(),
      refresh: vi.fn(),
    });

    expect(openWindow).toHaveBeenCalledWith({
      kind: 'transition',
      task: detailWithPress,
      transition,
    });
    expect(apiMock).not.toHaveBeenCalled();
  });
});

describe('runKanbanStageMove (DnD по колонкам, #438)', () => {
  const makeTask = (stageId: string): TaskListItem =>
    ({
      id: 'task-1',
      stage: { id: stageId, name: 'Статус', order: 0, systemState: 'active', color: 'info' },
    }) as unknown as TaskListItem;

  it('учитывает исходную стадию fromStageId даже после оптимистичной мутации task.stage.id и открывает окно перехода', async () => {
    const transition = baseTransition({
      toStageId: 'st-2',
      form: { enabled: true, sections: [{ kind: 'comment', required: true }] },
    });
    apiMock.mockResolvedValueOnce([transition]);
    const openWindow = vi.fn();
    const dnd = { onError: vi.fn(), onSettled: vi.fn() };

    // task.stage.id уже оптимистично переписан на st-2, но исходная колонка была st-1.
    await runKanbanStageMove(
      makeTask('st-2'),
      'st-2',
      0,
      dnd,
      {
        loadDetail: vi.fn().mockResolvedValue(DETAIL),
        openWindow,
        openBlockedDialog: vi.fn(),
        refresh: vi.fn(),
      },
      'st-1',
    );

    expect(apiMock).toHaveBeenCalledWith('/tasks/task-1/transitions');
    expect(openWindow).toHaveBeenCalledWith({
      kind: 'transition',
      task: DETAIL,
      transition,
      dnd,
    });
    expect(dnd.onError).not.toHaveBeenCalled();
  });

  it('при перестановке внутри той же стадии шлёт PATCH stageId + index', async () => {
    apiMock.mockResolvedValueOnce({});
    const refresh = vi.fn();
    const dnd = { onError: vi.fn(), onSettled: vi.fn() };

    await runKanbanStageMove(
      makeTask('st-1'),
      'st-1',
      2,
      dnd,
      {
        loadDetail: vi.fn(),
        openWindow: vi.fn(),
        openBlockedDialog: vi.fn(),
        refresh,
      },
      'st-1',
    );

    expect(apiMock).toHaveBeenCalledWith('/tasks/task-1', {
      method: 'PATCH',
      body: { stageId: 'st-1', index: 2 },
    });
    expect(refresh).toHaveBeenCalledWith('task-1');
    expect(dnd.onSettled).toHaveBeenCalledTimes(1);
  });

  it('если перехода в целевую колонку нет — откатывает перенос и показывает ошибку', async () => {
    apiMock.mockResolvedValueOnce([]);
    const dnd = { onError: vi.fn(), onSettled: vi.fn() };

    await runKanbanStageMove(
      makeTask('st-2'),
      'st-2',
      0,
      dnd,
      {
        loadDetail: vi.fn(),
        openWindow: vi.fn(),
        openBlockedDialog: vi.fn(),
        refresh: vi.fn(),
      },
      'st-1',
    );

    expect(toastErrorMock).toHaveBeenCalledTimes(1);
    expect(dnd.onError).toHaveBeenCalledTimes(1);
    expect(dnd.onSettled).toHaveBeenCalledTimes(1);
  });
});

describe('runKanbanAction: вводные гейты и внешние блокеры (#1441)', () => {
  it('открывает окно для действия без формы, если все гейты закрываются в окне', async () => {
    const openWindow = vi.fn();
    const action = {
      id: 'act-1',
      name: 'Зафиксировать итог',
      display: 'button',
      intent: 'action',
      form: null,
      validators: [{ kind: 'result_present' }],
      blockedBy: [{ kind: 'result_present' }],
    } as unknown as Parameters<typeof runKanbanAction>[1];

    await runKanbanAction('task-1', action, {
      loadDetail: vi.fn().mockResolvedValue(DETAIL),
      openWindow,
      openBlockedDialog: vi.fn(),
      refresh: vi.fn(),
    });

    expect(openWindow).toHaveBeenCalledWith({ kind: 'action', task: DETAIL, action });
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  it('показывает тост ошибки для действия с внешним блокером', async () => {
    const openWindow = vi.fn();
    const action = {
      id: 'act-2',
      name: 'Закрыть пакет',
      display: 'button',
      intent: 'action',
      form: null,
      validators: [{ kind: 'no_open_subtasks' }],
      blockedBy: [{ kind: 'no_open_subtasks', count: 2 }],
    } as unknown as Parameters<typeof runKanbanAction>[1];

    await runKanbanAction('task-1', action, {
      loadDetail: vi.fn().mockResolvedValue(DETAIL),
      openWindow,
      openBlockedDialog: vi.fn(),
      refresh: vi.fn(),
    });

    expect(openWindow).not.toHaveBeenCalled();
    expect(toastErrorMock).toHaveBeenCalledTimes(1);
  });
});
