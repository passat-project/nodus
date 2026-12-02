import { describe, expect, it } from 'vitest';
import type { WorkflowAction, WorkflowTransition } from '@nodus/contracts';

import { selectPrimaryAction } from './task-primary-action.service.js';

/** Unit-тесты выбора главной кнопки-действия для карточки канбана (#438). */
describe('selectPrimaryAction (#438)', () => {
  const transition = (over: Partial<WorkflowTransition>): WorkflowTransition =>
    ({
      id: '11111111-1111-4111-8111-111111111111',
      name: 'Согласовать',
      toStageId: '22222222-2222-4222-8222-222222222222',
      toStageName: 'Согласовано',
      toStageColor: 'success',
      toSystemState: 'active',
      display: 'button',
      intent: 'action',
      blockedBy: [],
      canOverride: false,
      form: null,
      ...over,
    }) as WorkflowTransition;

  const action = (over: Partial<WorkflowAction>): WorkflowAction =>
    ({
      id: '33333333-3333-4333-8333-333333333333',
      name: 'Подтвердить получение',
      display: 'primary',
      intent: 'action',
      form: null,
      blockedBy: [],
      ...over,
    }) as WorkflowAction;

  it('отдаёт приоритет коллективной кнопке сбора, затем primary, затем незаблокированной', () => {
    const pressBtn = transition({
      id: '11111111-1111-4111-8111-111111111119',
      name: 'Ознакомлен',
    });
    expect(
      selectPrimaryAction(
        [transition({ display: 'primary' }), pressBtn],
        [],
        new Set([pressBtn.id]),
      ),
    ).toEqual({
      kind: 'press',
      id: pressBtn.id,
      name: 'Ознакомлен',
      needsForm: true,
      blocked: false,
      blockedReason: null,
    });

    const primaryBlocked = transition({
      id: '11111111-1111-4111-8111-111111111112',
      name: 'Завершить',
      display: 'primary',
      blockedBy: [{ kind: 'checklist_complete' } as never],
    });
    const secondary = transition({
      id: '11111111-1111-4111-8111-111111111113',
      name: 'На паузу',
      display: 'button',
    });
    const chosen = selectPrimaryAction([secondary, primaryBlocked], []);
    expect(chosen?.id).toBe(primaryBlocked.id);
    expect(chosen?.blocked).toBe(true);
    expect(chosen?.blockedReason).toBeTruthy();
  });

  it('игнорирует служебные кнопки и выбирает action с intent=action, если переходов нет', () => {
    const svcTransition = transition({ intent: 'service' });
    const svcAction = action({ id: '33333333-3333-4333-8333-333333333331', intent: 'service' });
    const actAction = action({
      id: '33333333-3333-4333-8333-333333333332',
      intent: 'action',
      form: { enabled: true, sections: [] } as never,
    });
    expect(selectPrimaryAction([svcTransition], [svcAction])).toBeNull();
    expect(selectPrimaryAction([svcTransition], [svcAction, actAction])).toEqual({
      kind: 'action',
      id: actAction.id,
      name: actAction.name,
      needsForm: true,
      blocked: false,
      blockedReason: null,
    });
  });
});
