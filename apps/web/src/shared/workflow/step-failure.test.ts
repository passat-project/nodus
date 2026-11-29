import { describe, expect, it } from 'vitest';
import { ui } from '@nodus/contracts';

import { stepFailureText } from './step-failure.js';

const s = ui.automation.steps;

const failure = (overrides: Record<string, unknown> = {}) => ({
  step: '3',
  stepKind: 'notify',
  reason: 'no_transition',
  record: {
    id: '30000000-0000-4000-8000-000000000201',
    entityKind: 'task',
    name: 'Задание → КЖ1.1',
  },
  hiddenRecord: false,
  ...overrides,
});

describe('stepFailureText — отказ шага при нажатии (#634)', () => {
  it('номер и вид шага, причина и запись, на которой шаг упал', () => {
    expect(stepFailureText(failure())).toBe(
      `${s.stepNumber} 3 «${s.kinds.notify}»: ${s.failure.reasons.no_transition} — «Задание → КЖ1.1»`,
    );
  });

  it('невидимая нажавшему запись — без имени', () => {
    expect(stepFailureText(failure({ record: null, hiddenRecord: true }))).toBe(
      `${s.stepNumber} 3 «${s.kinds.notify}»: ${s.failure.reasons.no_transition} — ${s.failure.hiddenRecord}`,
    );
  });

  it('текст причины кнопки добавляется после записи', () => {
    expect(
      stepFailureText(failure({ record: null, hiddenRecord: false, detail: 'Не сданы подзадачи' })),
    ).toBe(
      `${s.stepNumber} 3 «${s.kinds.notify}»: ${s.failure.reasons.no_transition}. Не сданы подзадачи`,
    );
  });

  it('неизвестный вид шага называется как пришёл с сервера', () => {
    expect(stepFailureText(failure({ stepKind: 'future_step' }))).toContain('«future_step»');
  });

  it('не отказ шага — null (вызывающий покажет общий текст)', () => {
    expect(stepFailureText(undefined)).toBeNull();
    expect(stepFailureText({ reasons: [] })).toBeNull();
    expect(stepFailureText(failure({ reason: 'unknown_reason' }))).toBeNull();
  });
});
