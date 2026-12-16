import { describe, expect, it } from 'vitest';

import { taskNotices } from './task-notifications.js';

describe('taskNotices', () => {
  it('создание: ответственному и соисполнителям, не себе', () => {
    const n = taskNotices(
      'task.created',
      { number: 7, title: 'Справка', assigneeId: 'a', coexecutorIds: ['c', 'me'] },
      'me',
    );
    expect(n.map((x) => [x.userId, x.kind])).toEqual([
      ['a', 'action.assignment'],
      ['c', 'action.assignment'],
    ]);
    expect(n[0]!.subjectTitle).toBe('Справка');
    expect(n[0]!.preview).toBe('Вам назначена эта задача');
  });

  it('создание в начальном статусе с решающими: внешние решающие получают action.decision (#1616)', () => {
    const n = taskNotices(
      'task.created',
      {
        number: 42,
        title: 'Переработка · Иванов И.И. · 16.12.2026',
        assigneeId: 'me',
        coexecutorIds: ['cfo', 'co'],
        deciderIds: ['cfo', 'me'],
        roleActionUserIds: ['watcher', 'cfo'],
      },
      'me',
    );
    expect(n.map((x) => [x.userId, x.kind])).toEqual([
      ['cfo', 'action.decision'],
      ['co', 'action.assignment'],
      ['watcher', 'task.stage_action'],
    ]);
  });

  it('завершение — постановщику, возврат — ответственному', () => {
    const base = { number: 1, toStageName: 'Завершена', creatorId: 'cr', assigneeId: 'as' };
    expect(
      taskNotices(
        'task.stage_changed',
        { ...base, fromState: 'active', toState: 'closed', toStageOutcome: 'success' },
        'as',
      ),
    ).toMatchObject([{ userId: 'cr', kind: 'task.completed' }]);
    expect(
      taskNotices('task.stage_changed', { ...base, fromState: 'done', toState: 'active' }, 'cr'),
    ).toMatchObject([{ userId: 'as', kind: 'task.returned' }]);
    expect(
      taskNotices('task.stage_changed', { ...base, fromState: 'backlog', toState: 'active' }, 'as'),
    ).toEqual([]);
  });

  it('вход в «Утверждение» — постановщику awaiting_approval, кроме нажавшего (#378)', () => {
    const base = { number: 3, toStageName: 'На утверждении', creatorId: 'cr', assigneeId: 'as' };
    expect(
      taskNotices(
        'task.stage_changed',
        { ...base, fromState: 'active', toState: 'done', toStageOutcome: null },
        'as',
      ),
    ).toMatchObject([{ userId: 'cr', kind: 'task.awaiting_approval' }]);
    // Постановщик сам нажал — тишина.
    expect(
      taskNotices(
        'task.stage_changed',
        { ...base, fromState: 'active', toState: 'done', toStageOutcome: null },
        'cr',
      ),
    ).toEqual([]);
  });

  it('удаление задачи — ответственному и соисполнителям, наблюдателю нет (#1545)', () => {
    expect(
      taskNotices(
        'task.deleted',
        {
          number: 9,
          title: 'Т',
          assigneeId: 'as',
          coexecutorIds: ['co'],
          audience: ['cr', 'as', 'co', 'ob'],
        },
        'cr',
      ),
    ).toMatchObject([
      { userId: 'as', kind: 'task.deleted' },
      { userId: 'co', kind: 'task.deleted' },
    ]);
    // Удалил сам ответственный — себе уведомления нет.
    expect(taskNotices('task.deleted', { number: 10, assigneeId: 'cr' }, 'cr')).toEqual([]);
  });

  it('отмена — исполнителю и соисполнителям, кроме нажавшего; наблюдателю — нет (#378)', () => {
    const base = {
      number: 4,
      toStageName: 'Отменена',
      creatorId: 'cr',
      assigneeId: 'as',
      coexecutorIds: ['co'],
      audience: ['cr', 'as', 'co', 'ob'],
    };
    expect(
      taskNotices(
        'task.stage_changed',
        { ...base, fromState: 'active', toState: 'closed', toStageOutcome: 'cancelled' },
        'cr',
      ),
    ).toMatchObject([
      { userId: 'as', kind: 'task.cancelled' },
      { userId: 'co', kind: 'task.cancelled' },
    ]);
    // Выполнена — прежнее правило (постановщику), не «отменена».
    expect(
      taskNotices(
        'task.stage_changed',
        {
          number: 5,
          toStageName: 'Завершена',
          creatorId: 'cr',
          assigneeId: 'as',
          fromState: 'active',
          toState: 'closed',
          toStageOutcome: 'success',
        },
        'as',
      ),
    ).toMatchObject([{ userId: 'cr', kind: 'task.completed' }]);
  });

  it('отклонена — автору и исполнителю, не «работа принята» (#430)', () => {
    const base = { number: 7, toStageName: 'Отклонена', creatorId: 'cr', assigneeId: 'as' };
    expect(
      taskNotices(
        'task.stage_changed',
        { ...base, fromState: 'done', toState: 'closed', toStageOutcome: 'rejected' },
        'cr',
      ),
    ).toMatchObject([{ userId: 'as', kind: 'task.rejected' }]);
    expect(
      taskNotices(
        'task.stage_changed',
        { ...base, fromState: 'done', toState: 'closed', toStageOutcome: 'rejected' },
        'as',
      ),
    ).toMatchObject([{ userId: 'cr', kind: 'task.rejected' }]);
  });

  it('утверждение (с «Утверждения» в итог «выполнена») — исполнителю «работа принята»', () => {
    const base = { number: 6, toStageName: 'Завершена', creatorId: 'cr', assigneeId: 'as' };
    expect(
      taskNotices(
        'task.stage_changed',
        { ...base, fromState: 'done', toState: 'closed', toStageOutcome: 'success' },
        'cr',
      ),
    ).toEqual([expect.objectContaining({ userId: 'as', kind: 'task.approved' })]);
  });

  it('отмена с этапа «Утверждение» — тоже исполнителю и соисполнителям', () => {
    const n = taskNotices(
      'task.stage_changed',
      {
        number: 8,
        toStageName: 'Отменена',
        creatorId: 'cr',
        assigneeId: 'as',
        coexecutorIds: ['co'],
        fromState: 'done',
        toState: 'closed',
        toStageOutcome: 'cancelled',
      },
      'cr',
    );
    expect(n.map((x) => [x.userId, x.kind])).toEqual([
      ['as', 'task.cancelled'],
      ['co', 'task.cancelled'],
    ]);
  });

  it('итог → итог и фоновый перенос публикации — без уведомлений', () => {
    const base = { number: 9, toStageName: 'Завершена', creatorId: 'cr', assigneeId: 'as' };
    expect(
      taskNotices(
        'task.stage_changed',
        { ...base, fromState: 'closed', toState: 'closed', toStageOutcome: 'success' },
        'cr',
      ),
    ).toEqual([]);
    expect(
      taskNotices(
        'task.stage_changed',
        {
          ...base,
          fromState: 'active',
          toState: 'closed',
          toStageOutcome: 'success',
          cause: 'workflow_migration',
        },
        null,
      ),
    ).toEqual([]);
  });

  it('просрочка — обоим без дублей, с датой истёкшего срока без ПП-', () => {
    const overdue = taskNotices(
      'task.overdue',
      {
        number: 2,
        title: 'T',
        deadline: '2026-12-05T14:00:00.000Z',
        assigneeId: 'x',
        creatorId: 'x',
      },
      null,
    );
    expect(overdue).toHaveLength(1);
    expect(overdue[0]).toEqual({
      userId: 'x',
      kind: 'action.deadline',
      subjectTitle: 'T',
      preview: 'Истёк срок выполнения задачи · был до 5 декабря, 17:00',
    });
  });

  it('решающие нового статуса — «Ждёт вашего решения», нажавший исключён (#433)', () => {
    expect(
      taskNotices(
        'task.stage_changed',
        {
          number: 7,
          title: 'Заявка',
          fromState: 'active',
          toState: 'active',
          creatorId: 'c',
          assigneeId: 'a',
          deciderIds: ['d1', 'd2', 'c'],
        },
        'd1',
      ),
    ).toEqual([
      {
        userId: 'd2',
        kind: 'action.decision',
        subjectTitle: 'Заявка',
        preview: 'Задача ждёт вашего решения',
      },
      {
        userId: 'c',
        kind: 'action.decision',
        subjectTitle: 'Заявка',
        preview: 'Задача ждёт вашего решения',
      },
    ]);
  });

  it('фоновый перенос публикации не уведомляет решающих (#433)', () => {
    expect(
      taskNotices(
        'task.stage_changed',
        {
          number: 7,
          toStageName: 'Ждёт',
          fromState: 'backlog',
          toState: 'active',
          creatorId: 'c',
          assigneeId: 'a',
          cause: 'workflow_migration',
          deciderIds: ['d1'],
        },
        null,
      ),
    ).toEqual([]);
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
