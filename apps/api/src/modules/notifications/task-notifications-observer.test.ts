import { describe, expect, it } from 'vitest';

import { taskNotices } from './task-notifications.js';

describe('taskNotices: участники и наблюдатели', () => {
  it('добавление участников: observer → task.observer_added, silent: true → пустой массив (#440)', () => {
    expect(
      taskNotices(
        'task.participants_changed',
        {
          number: 2,
          title: 'T',
          added: [
            { userId: 'o', role: 'observer' },
            { userId: 'co', role: 'coexecutor' },
            { userId: 'me', role: 'observer' },
          ],
        },
        'me',
      ),
    ).toEqual([
      { userId: 'o', kind: 'task.observer_added', preview: 'ПП-2 · T' },
      { userId: 'co', kind: 'action.assignment', preview: 'ПП-2 · T' },
    ]);

    expect(
      taskNotices(
        'task.participants_changed',
        {
          number: 2,
          title: 'T',
          silent: true,
          added: [
            { userId: 'o', role: 'observer' },
            { userId: 'co', role: 'coexecutor' },
          ],
        },
        'me',
      ),
    ).toEqual([]);
  });
});
