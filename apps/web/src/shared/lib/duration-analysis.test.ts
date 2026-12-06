import { describe, expect, it } from 'vitest';
import { ui } from '@nodus/contracts';

import {
  analyzeDuration,
  durationErrorMessage,
  presetsForMaxMinutes,
} from './duration-analysis.js';
import { MAX_PLANNED_MINUTES, MAX_TIME_ENTRY_MINUTES } from './minutes.js';

describe('analyzeDuration (#1265)', () => {
  it('пустая строка → empty', () => {
    expect(analyzeDuration('')).toEqual({ kind: 'empty' });
    expect(analyzeDuration('   ')).toEqual({ kind: 'empty' });
  });

  it('голое число «2» предлагает часы, минуты и рабочие дни', () => {
    const res = analyzeDuration('2');
    expect(res.kind).toBe('valid');
    if (res.kind !== 'valid') return;
    expect(res.minutes).toBe(120);
    expect(res.suggestions.map((s) => s.minutes)).toEqual([120, 2, 960]);
    expect(res.suggestions[0]?.primary).toBe(true);
    expect(res.suggestions[2]?.note).toContain(ui.duration.workdayNote);
  });

  it('голое число «24» при лимите планового времени предлагает 24 м, 24 ч и 24 д', () => {
    const res = analyzeDuration('24');
    expect(res.kind).toBe('valid');
    if (res.kind !== 'valid') return;
    expect(res.minutes).toBe(24);
    expect(res.suggestions.map((s) => s.minutes)).toEqual([24, 1440, 11520]);
  });

  it('голое число «30» при лимите 24 ч отбрасывает вариант 30 ч', () => {
    const res = analyzeDuration('30', { maxMinutes: MAX_TIME_ENTRY_MINUTES });
    expect(res.kind).toBe('valid');
    if (res.kind !== 'valid') return;
    expect(res.suggestions.map((s) => s.minutes)).toEqual([30]);
  });

  it('десятичная дробь «1.30» предлагает 1 ч 18 м и альтернативу «как 1:30»', () => {
    const res = analyzeDuration('1.30');
    expect(res.kind).toBe('valid');
    if (res.kind !== 'valid') return;
    expect(res.minutes).toBe(78);
    expect(res.suggestions).toHaveLength(2);
    expect(res.suggestions[0]?.minutes).toBe(78);
    expect(res.suggestions[1]?.minutes).toBe(90);
    expect(res.suggestions[1]?.note).toContain('1:30');
  });

  it('однозначная запись «2ч 45м» и рабочие единицы «1д» / «1н» дают канон и пояснение', () => {
    const simple = analyzeDuration('2ч 45м');
    expect(simple).toEqual({
      kind: 'valid',
      minutes: 165,
      canonical: '2 ч 45 м',
      note: undefined,
      suggestions: [],
    });

    const day = analyzeDuration('1д');
    expect(day.kind === 'valid' && day.note).toBe(ui.duration.workdayNote);

    const week = analyzeDuration('1н');
    expect(week.kind === 'valid' && week.note).toBe(ui.duration.workweekNote);
  });

  it('возвращает точные сообщения для всех причин ошибок', () => {
    expect(durationErrorMessage('zero')).toBe(ui.duration.errorZero);
    expect(durationErrorMessage('minutes_overflow')).toBe(ui.duration.errorMinutesOverflow);
    expect(durationErrorMessage('seconds_unsupported')).toBe(ui.duration.errorSecondsUnsupported);
    expect(durationErrorMessage('over_limit', MAX_TIME_ENTRY_MINUTES)).toBe(
      ui.tasks.minutesOverLimit,
    );
    expect(durationErrorMessage('over_limit', MAX_PLANNED_MINUTES)).toContain('1666 ч 40 м');
    expect(durationErrorMessage('format')).toBe(ui.tasks.minutesInvalid);
  });

  it('подбирает пресеты по лимиту поля', () => {
    const entryPresets = presetsForMaxMinutes(MAX_TIME_ENTRY_MINUTES);
    expect(entryPresets.every((p) => p.minutes <= MAX_TIME_ENTRY_MINUTES)).toBe(true);
    expect(entryPresets[0]?.minutes).toBe(15);

    const plannedPresets = presetsForMaxMinutes(MAX_PLANNED_MINUTES);
    expect(plannedPresets.some((p) => p.minutes === 960)).toBe(true);

    const capped = presetsForMaxMinutes(120);
    expect(capped.every((p) => p.minutes <= 120)).toBe(true);
  });
});
