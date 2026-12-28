import { describe, expect, it } from 'vitest';
import type { TaskDetail, WorkflowTransition } from '@nodus/contracts';

import { needsActiveTransitionWindow, pickTransitionToActive } from './smart-timer-start.js';

function makeTransition(overrides: Partial<WorkflowTransition> = {}): WorkflowTransition {
  return {
    id: 'tr-1',
    name: 'Взять в работу',
    fromStageId: 's-backlog',
    toStageId: 's-active',
    toStageName: 'В работе',
    toStageColor: 'info',
    toStageState: 'active',
    display: 'primary',
    intent: 'action',
    form: null,
    blockedBy: [],
    canOverride: false,
    ...overrides,
  } as WorkflowTransition;
}

const FULL_ACCESS = { canEdit: true, canLogTime: true, canCheck: true };

describe('pickTransitionToActive (#1974)', () => {
  it('возвращает null, если среди доступных переходов нет перехода в active', () => {
    const result = pickTransitionToActive(
      [makeTransition({ id: 'tr-done', toStageState: 'done' })],
      FULL_ACCESS,
    );
    expect(result).toBeNull();
  });

  it('предпочитает свободный переход без окна переходу с формой и заблокированному', () => {
    const blocked = makeTransition({
      id: 'tr-blocked',
      display: 'primary',
      blockedBy: [{ kind: 'no_open_subtasks', count: 1 }],
    });
    const withForm = makeTransition({
      id: 'tr-form',
      display: 'primary',
      form: { enabled: true, fields: [], result: null, comment: null, time: null } as never,
    });
    const direct = makeTransition({
      id: 'tr-direct',
      display: 'button',
    });

    expect(pickTransitionToActive([blocked, withForm, direct], FULL_ACCESS)?.id).toBe('tr-direct');
  });

  it('выбирает переход с вводной формой выше внешне заблокированного', () => {
    const externalBlocked = makeTransition({
      id: 'tr-ext',
      display: 'primary',
      blockedBy: [{ kind: 'no_open_subtasks', count: 2 }],
    });
    const withForm = makeTransition({
      id: 'tr-form',
      display: 'button',
      form: { enabled: true, fields: [], result: null, comment: null, time: null } as never,
    });

    expect(pickTransitionToActive([externalBlocked, withForm], FULL_ACCESS)?.id).toBe('tr-form');
  });

  it('выбирает обычный переход в active выше активного коллективного сбора (press, #1974)', () => {
    const pressTr = makeTransition({ id: 'tr-press', display: 'primary' });
    const normalTr = makeTransition({ id: 'tr-normal', display: 'button' });
    expect(pickTransitionToActive([pressTr, normalTr], FULL_ACCESS, 'tr-press')?.id).toBe(
      'tr-normal',
    );
  });
});

describe('needsActiveTransitionWindow (#1974)', () => {
  const detail = {
    id: 'task-1',
    access: { canEdit: true, canLogTime: true, canCheck: true },
    press: null,
  } as unknown as TaskDetail;

  it('возвращает false для прямого свободного перехода', () => {
    expect(needsActiveTransitionWindow(makeTransition(), detail)).toBe(false);
  });

  it('возвращает true для перехода с включённой формой', () => {
    const withForm = makeTransition({
      form: { enabled: true, fields: [], result: null, comment: null, time: null } as never,
    });
    expect(needsActiveTransitionWindow(withForm, detail)).toBe(true);
  });

  it('возвращает true при возврате в стадию с завершённым коллективным сбором', () => {
    const detailWithPress = {
      ...detail,
      press: {
        stageId: 's-active',
        completed: true,
        entries: [{ userId: 'u1', displayName: 'А', state: 'pressed' }],
      },
    } as unknown as TaskDetail;
    expect(
      needsActiveTransitionWindow(makeTransition({ toStageId: 's-active' }), detailWithPress),
    ).toBe(true);
  });
});
