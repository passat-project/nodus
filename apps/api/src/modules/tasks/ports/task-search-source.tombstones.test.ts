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

  it('пробрасывает шифр родительского проекта в payload.code и начало keywords задачи (#1774)', async () => {
    const now = new Date('2026-12-22T12:00:00.000Z');
    const prisma = {
      task: {
        findMany: vi.fn(async () => [
          {
            id: 't-with-proj',
            number: 412,
            typeId: null,
            title: 'Согласовать раздел КЖ',
            description: '',
            projectId: 'p-1',
            creatorId: 'u-1',
            assigneeId: 'u-2',
            deadline: null,
            confidential: false,
            customFields: {},
            createdAt: now,
            updatedAt: now,
            deletedAt: null,
            participants: [],
          },
          {
            id: 't-no-proj',
            number: 413,
            typeId: null,
            title: 'Внутренняя задача',
            description: '',
            projectId: null,
            creatorId: 'u-1',
            assigneeId: 'u-2',
            deadline: null,
            confidential: false,
            customFields: {},
            createdAt: now,
            updatedAt: now,
            deletedAt: null,
            participants: [],
          },
        ]),
      },
    };
    const projects = {
      allSecretProjectIds: vi.fn(async () => []),
      knowledgeStates: vi.fn(
        async () => new Map([['p-1', { visibility: 'open', status: 'active' }]]),
      ),
      refs: vi.fn(async () => [{ id: 'p-1', code: '50-23/37.1', name: 'Объект', color: 'blue' }]),
    };
    const provider = new TaskSearchSourceProvider(prisma as never, undefined, projects as never);

    const docs = await provider.load(['t-with-proj', 't-no-proj']);
    expect(projects.refs).toHaveBeenCalledWith(['p-1']);
    expect(docs[0]).toMatchObject({
      type: 'task',
      id: 't-with-proj',
      keywords: 'ПП-412 50-23/37.1',
      payload: expect.objectContaining({ number: 412, projectId: 'p-1', code: '50-23/37.1' }),
    });
    expect(docs[1]).toMatchObject({
      type: 'task',
      id: 't-no-proj',
      keywords: 'ПП-413',
    });
    expect((docs[1] as { payload: Record<string, unknown> }).payload['code']).toBeUndefined();
  });
});
