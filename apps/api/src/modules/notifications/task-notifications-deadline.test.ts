import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { taskNotices } from './task-notifications.js';

/** Смена срока задачи (#996): адресаты, вид и текст уведомления. */
describe('taskNotices: смена срока (#996)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T10:00:00.000Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  it('постановщику, ответственному и соисполнителям, кроме изменившего', () => {
    const payload = {
      number: 5,
      title: 'Переезд офиса',
      fields: ['deadline'],
      deadlineChanged: true,
      // 17:00 в Минске = 14:00 UTC: дата и время без сдвига.
      deadline: '2026-12-05T14:00:00.000Z',
      creatorId: 'cr',
      assigneeId: 'as',
      coexecutorIds: ['co'],
      audience: ['cr', 'as', 'co', 'ob'],
    };
    expect(taskNotices('task.updated', payload, 'cr')).toEqual([
      {
        userId: 'as',
        kind: 'task.deadline_changed',
        subjectTitle: 'Переезд офиса',
        preview: 'Срок изменён: до 5 декабря, 17:00',
      },
      {
        userId: 'co',
        kind: 'task.deadline_changed',
        subjectTitle: 'Переезд офиса',
        preview: 'Срок изменён: до 5 декабря, 17:00',
      },
    ]);
    // Изменил ответственный — постановщику и соисполнителю.
    expect(taskNotices('task.updated', payload, 'as')).toMatchObject([
      { userId: 'cr', kind: 'task.deadline_changed' },
      { userId: 'co', kind: 'task.deadline_changed' },
    ]);
  });

  it('снятие срока — «срок снят»; без маркера фактической смены — тишина', () => {
    const base = {
      number: 5,
      title: 'Переезд офиса',
      fields: ['deadline'],
      deadlineChanged: true,
      deadline: null,
      creatorId: 'cr',
      assigneeId: 'as',
    };
    expect(taskNotices('task.updated', base, 'cr')).toEqual([
      {
        userId: 'as',
        kind: 'task.deadline_changed',
        subjectTitle: 'Переезд офиса',
        preview: 'Срок снят',
      },
    ]);
    // «Просто сохранил» карточку: deadline пришёл, фактической смены нет.
    expect(taskNotices('task.updated', { ...base, deadlineChanged: false }, 'cr')).toEqual([]);
    expect(taskNotices('task.updated', { ...base, deadlineChanged: undefined }, 'cr')).toEqual([]);
    // Правка других полей.
    expect(
      taskNotices('task.updated', { ...base, fields: ['title'], deadlineChanged: false }, 'cr'),
    ).toEqual([]);
  });
});

describe('taskNotices — напоминание о скором сроке (#1676)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-20T10:00:00.000Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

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

  it('показывает год ДД.ММ.ГГГГ, когда срок задачи приходится на другой год (#2078)', () => {
    const notices = taskNotices(
      'task.deadline_soon',
      {
        title: 'План на январь',
        deadline: '2027-01-12T14:00:00.000Z',
        creatorId: 'cr',
        assigneeId: 'as',
      },
      null,
    );
    expect(notices[0]?.preview).toBe(
      'Срок выполнения задачи истекает в ближайший рабочий день · до 12.01.2027, 17:00',
    );
  });
});
