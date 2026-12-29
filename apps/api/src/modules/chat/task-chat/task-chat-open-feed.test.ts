import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import type { TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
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

  it('отказывает (404), если задача конфиденциальна или невидима; открывает не-участнику проекта при видимой задаче (#1961)', async () => {
    await expect(
      makeService({ confidential: true }).service.openForUser('t-1', {
        id: 'u-project-member',
        permissions: [],
      }),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });

    // Открытая неконфиденциальная задача, видимая пользователю (например, админу или зрителю открытого проекта),
    // открывается в тихом режиме read-only даже без членства в ростере проекта (#1961).
    await expect(
      makeService({ inProjectRoster: false }).service.openForUser('t-1', {
        id: 'u-project-member',
        permissions: [],
      }),
    ).resolves.toBe('conv-1');
  });

  it('LIVE-01 (#1916): работает с реальным экземпляром класса-провайдера (методы на прототипе читают this.prisma)', async () => {
    const findUnique = vi.fn<
      (args: unknown) => Promise<{
        projectId: string;
        systemState: string;
        deletedAt: Date | null;
        confidential: boolean;
        typeId: string;
      }>
    >(async () => ({
      projectId: 'p-1',
      systemState: 'active',
      deletedAt: null,
      confidential: false,
      typeId: 'type-std',
    }));

    /**
     * Настоящий экземпляр класса с прототипными методами, обращающимися к `this.prisma`
     * (1-в-1 с `TaskChatReaderProvider`): отрыв контекста деструктуризацией
     * `const { projectIdAndClosed } = this.tasks` гарантированно роняет тест с `TypeError`.
     */
    class ClassInstanceTaskChatReader implements Pick<
      TaskChatReader,
      | 'canView'
      | 'roster'
      | 'isDecider'
      | 'projectIdAndClosed'
      | 'confidentialTaskIds'
      | 'isPublicToProject'
    > {
      constructor(private readonly prisma: { task: { findUnique: typeof findUnique } }) {}

      async canView(): Promise<boolean> {
        return true;
      }

      async roster() {
        return {
          creatorId: 'u-creator',
          members: [
            { userId: 'u-creator', muted: false },
            { userId: 'u-assignee', muted: false },
          ],
        };
      }

      async isDecider(): Promise<boolean> {
        return false;
      }

      async projectIdAndClosed(taskId: string) {
        const row = await this.prisma.task.findUnique({ where: { id: taskId } });
        return row
          ? {
              projectId: row.projectId,
              closed: row.deletedAt !== null || row.systemState === 'closed',
              deleted: row.deletedAt !== null,
            }
          : null;
      }

      async confidentialTaskIds(taskIds: readonly string[]) {
        const row = await this.prisma.task.findUnique({ where: { id: taskIds[0] } });
        return row?.confidential ? new Set(taskIds) : new Set<string>();
      }

      async isPublicToProject(taskId: string) {
        const row = await this.prisma.task.findUnique({ where: { id: taskId } });
        return Boolean(row && !row.confidential && row.deletedAt === null);
      }
    }

    const realProvider = new ClassInstanceTaskChatReader({ task: { findUnique } });

    const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) };
    const repo = {
      find: vi.fn(async () => 'conv-real-1'),
      lock: vi.fn(async () => undefined),
      members: vi.fn(async () => ['u-creator', 'u-assignee']),
      syncEntityState: vi.fn(async () => false),
      addMembers: vi.fn(async () => []),
      removeMembers: vi.fn(async () => undefined),
    };
    const eventBus = { emit: vi.fn(async () => undefined) };
    const projects = {
      canView: vi.fn(async () => true),
      roster: vi.fn(async () => ({
        managerId: 'u-mgr',
        memberIds: ['u-project-member'],
      })),
    };

    const service = new TaskChatService(
      repo as never,
      txRunner as never,
      eventBus as never,
      realProvider as unknown as TaskChatReader,
      projects as never,
    );

    const convId = await service.openForUser('t-1', { id: 'u-project-member', permissions: [] });
    expect(convId).toBe('conv-real-1');
    expect(findUnique).toHaveBeenCalled();
  });
});
