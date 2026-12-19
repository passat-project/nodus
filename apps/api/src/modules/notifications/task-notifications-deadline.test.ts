import { describe, expect, it } from 'vitest';

import { taskNotices } from './task-notifications.js';

describe('taskNotices — напоминание о скором сроке (#1676)', () => {
  it('уведомляет исполнителя и соисполнителей, но не постановщика', () => {
    const notices = taskNotices(
      'task.deadline_soon',
      {
        title: 'Собрать отчёт',
        deadline: '2026-12-21T14:00:00.000Z',
        creatorId: 'cr',
        assigneeId: 'as',
        coexecutorIds: ['co1', 'as'],
      },
      null,
    );
    expect(notices).toEqual([
      {
        userId: 'as',
        kind: 'task.deadline_soon',
        subjectTitle: 'Собрать отчёт',
        preview: 'Срок выполнения задачи истекает в ближайший рабочий день · до 21 декабря, 17:00',
      },
      {
        userId: 'co1',
        kind: 'task.deadline_soon',
        subjectTitle: 'Собрать отчёт',
        preview: 'Срок выполнения задачи истекает в ближайший рабочий день · до 21 декабря, 17:00',
      },
    ]);
  });

  it('defence-in-depth для секретного проекта: отсекает получателя вне audience', () => {
    const filtered = taskNotices(
      'task.deadline_soon',
      {
        title: 'Секретная',
        deadline: '2026-12-21T14:00:00.000Z',
        audience: ['co1'],
        creatorId: 'cr',
        assigneeId: 'as',
        coexecutorIds: ['co1'],
      },
      null,
    );
    expect(filtered.map((n) => n.userId)).toEqual(['co1']);
  });
});
