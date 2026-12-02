import { describe, expect, it } from 'vitest';
import type { TaskListItem } from '@nodus/contracts';

import { deadlineMatch } from './task-filter-fields.js';

const taskWith = (deadline: string | null) => ({ deadline }) as unknown as TaskListItem;

describe('deadlineMatch — фильтр «Крайний срок» (#1185)', () => {
  it('день срока локальный: 00:30 местного попадает в свой день', () => {
    // В UTC это ещё предыдущий день — срез slice(0, 10) терял такую задачу.
    const local = new Date(2026, 9, 25, 0, 30);
    expect(
      deadlineMatch(taskWith(local.toISOString()), { from: '2026-10-25', to: '2026-10-25' }),
    ).toBe(true);
  });

  it('вне диапазона и без срока — не проходит', () => {
    const local = new Date(2026, 9, 25, 0, 30);
    expect(
      deadlineMatch(taskWith(local.toISOString()), { from: '2026-10-26', to: '2026-10-27' }),
    ).toBe(false);
    expect(deadlineMatch(taskWith(null), {})).toBe(false);
  });
});
