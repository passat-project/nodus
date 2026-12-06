import { describe, expect, it, vi } from 'vitest';

import { TasksQueryRepository } from '../tasks/tasks-query.repository.js';
import { TaskChatReaderProvider } from './task-chat-reader.provider.js';
import { TaskSearchSourceProvider } from './task-search-source.provider.js';

describe('TaskSearchSourceProvider tombstones и deletedTaskIds (#1264)', () => {
  it('возвращает tombstone для отсутствующих задач в load() и различает deleted/live', async () => {
    const prisma = { task: { findMany: vi.fn(async () => []) } };
    const provider = new TaskSearchSourceProvider(prisma as never);
    expect(await provider.load([])).toEqual([]);
    expect(await provider.load(['t-missing'])).toEqual([
      expect.objectContaining({ type: 'task', id: 't-missing', deleted: true }),
    ]);

    const prismaTasks = { task: { findMany: vi.fn(async () => [{ id: 't-live-secret' }]) } };
    const tasksQuery = new TasksQueryRepository(prismaTasks as never);
    const reader = new TaskChatReaderProvider(tasksQuery, {} as never, {} as never, {} as never);
    expect(await reader.deletedTaskIds([])).toEqual(new Set());
    expect(await reader.deletedTaskIds(['t-live-secret', 't-deleted'])).toEqual(
      new Set(['t-deleted']),
    );
  });
});
