import { describe, expect, it } from 'vitest';
import type { WorkflowTransition } from '@nodus/contracts';

import { selectPrimaryAction } from './task-primary-action.service.js';

/** Создаёт тестовый переход для проверки разделения ввода и внешних блокеров (#1441). */
const transition = (over: Partial<WorkflowTransition>): WorkflowTransition =>
  ({
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Отправить на проверку',
    toStageId: '22222222-2222-4222-8222-222222222222',
    toStageName: 'На проверке',
    toStageColor: 'info',
    toStageState: 'done',
    toStageOutcome: null,
    display: 'primary',
    intent: 'action',
    blockedBy: [],
    canOverride: false,
    form: null,
    ...over,
  }) as WorkflowTransition;

describe('selectPrimaryAction: разделение ввода в окне и внешних блокеров (#1441)', () => {
  const fullAccess = { canEdit: true, canLogTime: true, canCheck: true };
  const coexecutorAccess = { canEdit: false, canLogTime: true, canCheck: true };

  it('оставляет кнопку активной (blocked: false, needsForm: true), когда все гейты закрываются окном', () => {
    const onlyWindow = transition({
      blockedBy: [
        { kind: 'result_present' } as never,
        { kind: 'fields_required', fields: ['deadline'] } as never,
      ],
    });
    expect(selectPrimaryAction([onlyWindow], [], new Set(), null, fullAccess)).toMatchObject({
      blocked: false,
      needsForm: true,
      blockedReason: null,
    });
  });

  it('считает fields_required внешним блокером для соисполнителя без canEdit', () => {
    const onlyWindow = transition({
      blockedBy: [
        { kind: 'result_present' } as never,
        { kind: 'fields_required', fields: ['deadline'] } as never,
      ],
    });
    expect(selectPrimaryAction([onlyWindow], [], new Set(), null, coexecutorAccess)).toMatchObject({
      blocked: true,
      needsForm: true,
      blockedReason: 'Не заполнены обязательные поля',
    });
  });

  it('объединяет все внешние причины через "; " и предпочитает кнопку без внешних блокеров', () => {
    const multiExternal = transition({
      id: '11111111-1111-4111-8111-111111111162',
      display: 'button',
      blockedBy: [
        { kind: 'result_present' } as never,
        { kind: 'no_open_subtasks', count: 2 } as never,
        { kind: 'checklist_complete' } as never,
      ],
    });
    const windowOnly = transition({
      id: '11111111-1111-4111-8111-111111111163',
      display: 'button',
      blockedBy: [{ kind: 'result_present' } as never],
    });

    const single = selectPrimaryAction([multiExternal], [], new Set(), null, fullAccess);
    expect(single?.blocked).toBe(true);
    expect(single?.needsForm).toBe(true);
    expect(single?.blockedReason).toBe(
      'Есть незавершённые подзадачи; Чек-лист выполнен не полностью',
    );

    const best = selectPrimaryAction([multiExternal, windowOnly], [], new Set(), null, fullAccess);
    expect(best?.id).toBe(windowOnly.id);
    expect(best?.blocked).toBe(false);
  });

  it('выставляет needsForm: true при возврате в стадию с завершённым коллективным сбором (pressReturn)', () => {
    const back = transition({
      id: '11111111-1111-4111-8111-111111111164',
      name: 'Вернуть в работу',
      toStageId: '22222222-2222-4222-8222-222222222299',
      blockedBy: [],
      form: null,
    });
    const picked = selectPrimaryAction(
      [back],
      [],
      new Set(),
      null,
      fullAccess,
      '22222222-2222-4222-8222-222222222299',
    );
    expect(picked).toMatchObject({ blocked: false, needsForm: true });
  });
});
