import { describe, expect, it } from 'vitest';

import { resetSessionState } from '../session-reset.js';
import { closeTaskCreate, openTaskCreate, useTaskCreateStore } from './task-create-store.js';

describe('useTaskCreateStore — сброс при смене сессии (#1915)', () => {
  it('закрывает открытое окно «Новая задача» при resetSessionState()', () => {
    openTaskCreate({ projectId: 'proj-1', title: 'Черновик' });
    expect(useTaskCreateStore.getState().prefill).toEqual({
      projectId: 'proj-1',
      title: 'Черновик',
    });

    resetSessionState();

    expect(useTaskCreateStore.getState().prefill).toBeNull();
  });

  it('остаётся корректным при повторном закрытии и открытии после сброса', () => {
    closeTaskCreate();
    resetSessionState();
    expect(useTaskCreateStore.getState().prefill).toBeNull();

    openTaskCreate({ parentId: 'task-1' });
    expect(useTaskCreateStore.getState().prefill).toEqual({ parentId: 'task-1' });
    closeTaskCreate();
  });
});
