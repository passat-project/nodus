import { Permission } from '@nodus/contracts';
import { expect, it, vi } from 'vitest';

import { TaskDeadlineReaderProvider } from './task-deadline-reader.provider.js';

const actor = {
  id: 'a',
  email: 'a@example.test',
  displayName: 'A',
  permissions: [Permission.TASK_VIEW_ALL],
};
const from = new Date('2026-12-01');
const to = new Date('2026-12-08');

it('не расширяет мой календарь до всех задач, чужих сборов и скрытых проектов', async () => {
  const findMany = vi.fn().mockResolvedValue([{ id: 't', number: 11, title: 'A', deadline: from }]);
  const resolve = vi.fn().mockResolvedValue({
    ...actor,
    hiddenProjectIds: ['secret'],
    pressTaskIds: ['external'],
  });
  const reader = new TaskDeadlineReaderProvider(
    { task: { findMany } } as never,
    { isEnabled: async () => true } as never,
    { resolve } as never,
  );
  expect(await reader.listDeadlinesForActor(actor, from, to)).toEqual([
    { id: 't', number: 11, title: 'A', deadline: from.toISOString() },
  ]);
  const where = findMany.mock.calls[0]?.[0].where;
  expect(where).toMatchObject({
    deletedAt: null,
    deadline: { gte: from, lt: to },
    AND: [
      {
        OR: [
          { creatorId: { in: ['a'] } },
          { assigneeId: { in: ['a'] } },
          { participants: { some: { userId: { in: ['a'] } } } },
        ],
      },
      {
        OR: [
          { OR: [{ projectId: null }, { projectId: { notIn: ['secret'] } }] },
          { systemState: { not: 'closed' } },
        ],
      },
    ],
  });
  expect(where.systemState.in).not.toContain('closed');
});

it('без модуля задач не читает даже область видимости', async () => {
  const resolve = vi.fn();
  const reader = new TaskDeadlineReaderProvider(
    {} as never,
    { isEnabled: async () => false } as never,
    { resolve } as never,
  );
  expect(await reader.listDeadlinesForActor(actor, from, to)).toEqual([]);
  expect(resolve).not.toHaveBeenCalled();
});
