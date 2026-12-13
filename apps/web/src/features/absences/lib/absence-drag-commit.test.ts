import { describe, expect, it } from 'vitest';

import { buildDragCommit } from './absence-drag-commit.js';

describe('absence-drag-commit: вычисление PATCH при перетаскивании полосы', () => {
  it('часовая правка, защита от фиктивного сдвига цельного дня и сброс времени при растяжении', () => {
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
    expect(buildDragCommit(partial, 'move', 0, 'slot')).toBeNull();
    expect(
      buildDragCommit(
        { ...partial, endDate: '2026-12-12', startTime: null, endTime: null },
        'move',
        2,
        'slot',
      ),
    ).toBeNull();
    const allDay = {
      startDate: '2026-12-10',
      endDate: '2026-12-10',
      startTime: null,
      endTime: null,
    };
    expect(buildDragCommit(allDay, 'move', 2, 'slot')).toBeNull();
    expect(buildDragCommit(allDay, 'start', -2, 'slot')).toBeNull();
    expect(buildDragCommit(allDay, 'start', 4, 'slot')?.patch).toEqual({
      startTime: '10:00',
      endTime: '20:00',
    });
    expect(buildDragCommit(partial, 'end', 2, 'day')?.patch).toEqual({
      endDate: '2026-12-12',
      startTime: null,
      endTime: null,
    });
    expect(buildDragCommit(partial, 'move', 0, 'day')).toBeNull();
  });
});
