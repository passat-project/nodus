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

  it('старт сбора — участникам «нужно сдать», автор исключён (#434)', () => {
    const payload = {
      number: 8,
      title: 'Сдать отчёт',
      transitionName: 'Завершить',
      broadcast: false,
      participantIds: ['u1', 'u2', 'me'],
    };
    expect(taskNotices('task.press_requested', payload, 'me')).toEqual([
      {
        userId: 'u1',
        kind: 'action.press',
        subjectTitle: 'Сдать отчёт',
        preview: 'Требуется сдать вашу отметку',
      },
      {
        userId: 'u2',
        kind: 'action.press',
        subjectTitle: 'Сдать отчёт',
        preview: 'Требуется сдать вашу отметку',
      },
    ]);
  });

  it('старт «Все сотрудники» — без персональных уведомлений (анти-спам)', () => {
    const payload = {
      number: 8,
      title: 'Ознакомление',
      transitionName: 'Ознакомлен',
      broadcast: true,
      participantIds: ['u1', 'u2'],
    };
    expect(taskNotices('task.press_requested', payload, 'me')).toEqual([]);
  });

  it('возврат отметки — адресно возвращённым (#434)', () => {
    const payload = {
      number: 8,
      title: 'Сдать отчёт',
      transitionName: 'Завершить',
      broadcast: true,
      userIds: ['u1', 'me'],
      reason: 'Доработать',
    };
    expect(taskNotices('task.press_returned', payload, 'me')).toEqual([
      {
        userId: 'u1',
        kind: 'task.press_returned',
        subjectTitle: 'Сдать отчёт',
        preview: 'Результат отметки возвращён на доработку',
      },
    ]);
  });

  it('все сдали, проверки не прошли — причины и сам ответственный (#434, В1)', () => {
    const payload = {
      number: 8,
      title: 'Сдать отчёт',
      audience: ['me'],
      transitionName: 'Завершить',
      reasons: ['Не внесено затраченное время'],
    };
    expect(taskNotices('task.press_blocked', payload, 'me')).toEqual([
      {
        userId: 'me',
        kind: 'task.press_blocked',
        subjectTitle: 'Сдать отчёт',
        preview: 'Все сдали, мешает: Не внесено затраченное время',
      },
    ]);
  });
});
