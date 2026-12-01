import { describe, expect, it } from 'vitest';

import {
  DAY_SLOTS,
  applyTimeDrag,
  buildDragCommit,
  hourOf,
  minutesToTime,
  slotToTime,
  timeToMinutes,
} from './timeline-hours.js';

describe('timeline-hours: рабочее окно 08:00–20:00 и жесты по времени (#1171)', () => {
  it('слоты и перевод времени', () => {
    expect(DAY_SLOTS).toBe(24);
    expect(slotToTime(0)).toBe('08:00');
    expect(slotToTime(14)).toBe('15:00');
    expect(slotToTime(24)).toBe('20:00');
    expect(timeToMinutes('15:30')).toBe(930);
    expect(minutesToTime(930)).toBe('15:30');
    expect(hourOf('14:30')).toBe(6.5);
  });

  it('перенос полосы сохраняет длительность и не выходит за границы 08:00–20:00', () => {
    const partial = { startTime: '15:00', endTime: '17:00' };
    expect(applyTimeDrag(partial, 'move', -4)).toEqual({ startTime: '13:00', endTime: '15:00' });
    expect(applyTimeDrag(partial, 'move', 20)).toEqual({ startTime: '18:00', endTime: '20:00' });
    expect(applyTimeDrag(partial, 'move', -30)).toEqual({ startTime: '08:00', endTime: '10:00' });
  });

  it('растяжение левого и правого края не схлопывает интервал короче 30 минут', () => {
    const partial = { startTime: '15:00', endTime: '17:00' };
    expect(applyTimeDrag(partial, 'start', 1)).toEqual({ startTime: '15:30', endTime: '17:00' });
    expect(applyTimeDrag(partial, 'start', 10)).toEqual({ startTime: '16:30', endTime: '17:00' });
    expect(applyTimeDrag(partial, 'end', -1)).toEqual({ startTime: '15:00', endTime: '16:30' });
    expect(applyTimeDrag(partial, 'end', -10)).toEqual({ startTime: '15:00', endTime: '15:30' });
  });

  it('однодневная запись «на весь день» при растяжении края берёт базой окно 08:00–20:00', () => {
    const allDay = { startTime: null, endTime: null };
    expect(applyTimeDrag(allDay, 'start', 4)).toEqual({ startTime: '10:00', endTime: '20:00' });
    expect(applyTimeDrag(allDay, 'end', -6)).toEqual({ startTime: '08:00', endTime: '17:00' });
  });

  it('buildDragCommit: часовая правка, защита от фиктивного сдвига цельного дня и сброс времени при растяжении', () => {
    const partial = {
      startDate: '2026-12-10',
      endDate: '2026-12-10',
      startTime: '11:00',
      endTime: '15:00',
    };
    expect(buildDragCommit(partial, 'move', 4, 'slot')).toEqual({
      next: {
        startDate: '2026-12-10',
        endDate: '2026-12-10',
        startTime: '13:00',
        endTime: '17:00',
      },
      patch: { startTime: '13:00', endTime: '17:00' },
    });
    // Нет сдвига — диалог не открываем.
    expect(buildDragCommit(partial, 'move', 0, 'slot')).toBeNull();
    // Многодневную запись нельзя двигать по часам.
    expect(
      buildDragCommit(
        { ...partial, endDate: '2026-12-12', startTime: null, endTime: null },
        'move',
        2,
        'slot',
      ),
    ).toBeNull();
    // Цельнодневная запись при сдвиге целиком остаётся 08:00–20:00 — фиктивного диалога нет.
    const allDay = {
      startDate: '2026-12-10',
      endDate: '2026-12-10',
      startTime: null,
      endTime: null,
    };
    expect(buildDragCommit(allDay, 'move', 2, 'slot')).toBeNull();
    expect(buildDragCommit(allDay, 'start', -2, 'slot')).toBeNull();
    // Сужение цельнодневной записи с края даёт реальное время.
    expect(buildDragCommit(allDay, 'start', 4, 'slot')?.patch).toEqual({
      startTime: '10:00',
      endTime: '20:00',
    });
    // Растяжение однодневной со временем на 2+ дня в дневном масштабе сбрасывает время.
    expect(buildDragCommit(partial, 'end', 2, 'day')?.patch).toEqual({
      endDate: '2026-12-12',
      startTime: null,
      endTime: null,
    });
    // Нулевой сдвиг по дням — null.
    expect(buildDragCommit(partial, 'move', 0, 'day')).toBeNull();
  });
});
