// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TaskDetail, WorkflowTransition } from '@nodus/contracts';

const { apiMock } = vi.hoisted(() => ({ apiMock: vi.fn() }));
vi.mock('../../../shared/api-client.js', () => ({ api: apiMock }));

import { runKanbanTransition } from './kanban-action-exec.js';

/** Unit-тесты маршрутизации переходов с канбана (#438): окно, диалог блокировки/обхода, прямой POST. */
afterEach(() => {
  apiMock.mockReset();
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
});
