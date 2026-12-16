import { describe, expect, it } from 'vitest';

import { taskNotices } from './task-notifications.js';

describe('taskNotices: ролевые переходы и причина замка срока (#1416)', () => {
  it('переход на стадию с ролевыми кнопками шлёт task.stage_action новым держателям', () => {
    expect(
      taskNotices(
        'task.stage_changed',
        {
          number: 9,
          title: 'Согласовать смету',
          fromState: 'active',
          toState: 'active',
          creatorId: 'c',
          assigneeId: 'a',
          roleActionUserIds: ['co1', 'a', 'me'],
        },
        'me',
      ),
    ).toEqual([
      {
        userId: 'co1',
        kind: 'task.stage_action',
        subjectTitle: 'Согласовать смету',
        preview: 'Требуется ваше действие на текущей стадии',
      },
      {
        userId: 'a',
        kind: 'task.stage_action',
        subjectTitle: 'Согласовать смету',
        preview: 'Требуется ваше действие на текущей стадии',
      },
    ]);
  });

  it('смена закреплённого срока добавляет lockReason в превью уведомления', () => {
    const notices = taskNotices(
      'task.updated',
      {
        number: 10,
        title: 'Выдать РД',
        deadlineChanged: true,
        deadline: '2026-12-20T15:00:00.000Z',
        lockReason: 'Задержка от смежников',
        assigneeId: 'a',
        creatorId: 'c',
        coexecutorIds: [],
      },
      'c',
    );
    expect(notices).toHaveLength(1);
    expect(notices[0]?.kind).toBe('task.deadline_changed');
    expect(notices[0]?.preview).toContain('Задержка от смежников');
  });
});
