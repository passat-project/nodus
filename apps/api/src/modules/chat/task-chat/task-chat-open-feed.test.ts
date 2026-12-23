import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { TaskChatService } from './task-chat.service.js';

/** Тесты выравнивания `openForUser` (by-task) с «Лентой» открытого проекта (#1794). */
describe('TaskChatService.openForUser via project feed (#1794)', () => {
  const makeService = (overrides?: {
    isPublic?: boolean;
    confidential?: boolean;
    canViewProject?: boolean;
    inProjectRoster?: boolean;
  }) => {
    const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) };
    const repo = {
      find: vi.fn(async () => 'conv-1'),
      lock: vi.fn(async () => undefined),
      members: vi.fn(async () => ['u-assignee']),
      syncEntityState: vi.fn(async () => false),
      addMembers: vi.fn(async () => []),
      removeMembers: vi.fn(async () => undefined),
      updateProjectContext: vi.fn(async () => undefined),
    };
    const eventBus = { emit: vi.fn(async () => undefined) };
    const tasks = {
      canView: vi.fn(async () => true),
      roster: vi.fn(async () => ({
        projectId: 'p-1',
        entityClosed: false,
        members: [{ userId: 'u-assignee', role: 'assignee' }],
      })),
      isDecider: vi.fn(async () => false),
      projectIdAndClosed: vi.fn(async () => ({ projectId: 'p-1', closed: false })),
      confidentialTaskIds: vi.fn(async () =>
        overrides?.confidential ? new Set(['t-1']) : new Set<string>(),
      ),
      isPublicToProject: vi.fn(async () => overrides?.isPublic ?? true),
    };
    const projects = {
      canView: vi.fn(async () => overrides?.canViewProject ?? true),
      roster: vi.fn(async () => ({
        managerId: 'u-mgr',
        memberIds: overrides?.inProjectRoster === false ? [] : ['u-project-member'],
      })),
    };
    const service = new TaskChatService(
      repo as never,
      txRunner as never,
      eventBus as never,
      tasks as never,
      projects as never,
    );
    return { service };
  };

  it('открывает беседу участнику открытого проекта для публичной неконфиденциальной задачи', async () => {
    const { service } = makeService();
    const convId = await service.openForUser('t-1', { id: 'u-project-member', permissions: [] });
    expect(convId).toBe('conv-1');
  });

  it('отказывает (404), если задача конфиденциальна, не публична или пользователь не в ростере проекта', async () => {
    await expect(
      makeService({ confidential: true }).service.openForUser('t-1', {
        id: 'u-project-member',
        permissions: [],
      }),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });

    await expect(
      makeService({ isPublic: false }).service.openForUser('t-1', {
        id: 'u-project-member',
        permissions: [],
      }),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });

    await expect(
      makeService({ inProjectRoster: false }).service.openForUser('t-1', {
        id: 'u-project-member',
        permissions: [],
      }),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });
});
