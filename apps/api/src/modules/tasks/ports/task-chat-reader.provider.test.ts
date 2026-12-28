import { Permission } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { TaskChatReaderProvider } from './task-chat-reader.provider.js';

const TASK_ID = '11111111-1111-4111-8111-111111111111';
const CREATOR = '22222222-2222-4222-8222-222222222222';
const ASSIGNEE = '33333333-3333-4333-8333-333333333333';
const OBSERVER = '44444444-4444-4444-8444-444444444444';

describe('TaskChatReaderProvider.canInviteObservers (#440)', () => {
  function setup(opts: { visible: boolean; hasTask?: boolean }) {
    const reads = {
      isVisible: vi.fn().mockResolvedValue(opts.visible),
      findLiveRoster: vi.fn().mockResolvedValue(
        opts.hasTask === false
          ? null
          : {
              creatorId: CREATOR,
              assigneeId: ASSIGNEE,
              participants: [{ userId: OBSERVER, role: 'observer' }],
            },
      ),
    };
    const viewers = {
      resolve: vi.fn().mockResolvedValue({
        id: CREATOR,
        permissions: [],
        subordinateIds: [],
        visibleProjectIds: [],
        hiddenProjectIds: [],
      }),
    };
    const provider = new TaskChatReaderProvider(
      reads as never,
      {} as never,
      viewers as never,
      {} as never,
    );
    return { provider };
  }

  it('разрешает постановщику, ответственному (с task.assignee_participants) и task.manage_any; запрещает наблюдателю и на невидимой задаче', async () => {
    const { provider } = setup({ visible: true });
    expect(await provider.canInviteObservers(TASK_ID, { id: CREATOR, permissions: [] })).toBe(true);
    expect(
      await provider.canInviteObservers(TASK_ID, {
        id: ASSIGNEE,
        permissions: [Permission.TASK_ASSIGNEE_PARTICIPANTS],
      }),
    ).toBe(true);
    expect(await provider.canInviteObservers(TASK_ID, { id: ASSIGNEE, permissions: [] })).toBe(
      false,
    );
    expect(await provider.canInviteObservers(TASK_ID, { id: OBSERVER, permissions: [] })).toBe(
      false,
    );
    expect(
      await provider.canInviteObservers(TASK_ID, {
        id: OBSERVER,
        permissions: [Permission.TASK_MANAGE_ANY],
      }),
    ).toBe(true);

    const hidden = setup({ visible: false });
    expect(
      await hidden.provider.canInviteObservers(TASK_ID, { id: CREATOR, permissions: [] }),
    ).toBe(false);

    const missing = setup({ visible: true, hasTask: false });
    expect(
      await missing.provider.canInviteObservers(TASK_ID, { id: CREATOR, permissions: [] }),
    ).toBe(false);
  });

  it('confidentialTaskIds делегирует проверку конфиденциальных/удалённых задач (#1251)', async () => {
    const reads = { findConfidentialIds: vi.fn(async () => new Set(['task-secret'])) };
    const provider = new TaskChatReaderProvider(
      reads as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const ids = await provider.confidentialTaskIds(['task-open', 'task-secret']);
    expect(reads.findConfidentialIds).toHaveBeenCalledWith(['task-open', 'task-secret']);
    expect(ids.has('task-secret')).toBe(true);
  });

  it('refs гидратирует тип задачи (icon, color) через catalog.typeRefs (#1407)', async () => {
    const reads = {
      findRefs: vi
        .fn()
        .mockResolvedValue([{ id: TASK_ID, number: 101, title: 'Задача 1', typeId: 'type-1' }]),
    };
    const catalog = {
      typeRefs: vi.fn().mockResolvedValue([
        {
          id: 'type-1',
          code: 'assignment',
          category: 'task',
          name: 'Поручение',
          icon: 'square-check',
          color: 'info',
        },
      ]),
    };
    const provider = new TaskChatReaderProvider(
      reads as never,
      {} as never,
      {} as never,
      {} as never,
      undefined,
      undefined,
      undefined,
      catalog as never,
    );
    const refs = await provider.refs([TASK_ID]);
    expect(catalog.typeRefs).toHaveBeenCalledWith(['type-1']);
    expect(refs).toEqual([
      {
        id: TASK_ID,
        number: 101,
        title: 'Задача 1',
        type: {
          id: 'type-1',
          code: 'assignment',
          category: 'task',
          name: 'Поручение',
          icon: 'square-check',
          color: 'info',
        },
      },
    ]);
  });

  it('deciderTaskIds возвращает [] при выключенном флаге tasks (#1709)', async () => {
    const deciders = { taskIdsFor: vi.fn(async () => [TASK_ID]) };
    const reads = { visibleIds: vi.fn(async () => [TASK_ID]) };
    const viewers = {
      resolve: vi.fn(async () => ({
        id: CREATOR,
        permissions: [],
        subordinateIds: [],
        visibleProjectIds: [],
        hiddenProjectIds: [],
      })),
    };
    const disabledFlags = { isEnabled: vi.fn(async () => false) };

    const providerDisabled = new TaskChatReaderProvider(
      reads as never,
      {} as never,
      viewers as never,
      deciders as never,
      undefined,
      undefined,
      disabledFlags as never,
    );

    expect(await providerDisabled.deciderTaskIds(CREATOR)).toEqual([]);
    expect(disabledFlags.isEnabled).toHaveBeenCalledWith('tasks');
    expect(deciders.taskIdsFor).not.toHaveBeenCalled();

    const enabledFlags = { isEnabled: vi.fn(async () => true) };
    const providerEnabled = new TaskChatReaderProvider(
      reads as never,
      {} as never,
      viewers as never,
      deciders as never,
      undefined,
      undefined,
      enabledFlags as never,
    );
    expect(await providerEnabled.deciderTaskIds(CREATOR)).toEqual([TASK_ID]);
    expect(deciders.taskIdsFor).toHaveBeenCalledWith(CREATOR);
  });

  it('canView и canViewMany: с prisma идут через fast-path без viewers.resolve, без prisma — фолбэк с freshProjects: true (#1714)', async () => {
    const prisma = {
      task: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: TASK_ID,
            deletedAt: null,
            projectId: null,
            confidential: false,
            systemState: 'open',
            typeId: 'type-1',
            creatorId: CREATOR,
            assigneeId: ASSIGNEE,
            participants: [],
          },
        ]),
      },
    };
    const viewers = { resolve: vi.fn() };
    const reads = { isVisible: vi.fn(), visibleIds: vi.fn() };
    const withPrisma = new TaskChatReaderProvider(
      reads as never,
      {} as never,
      viewers as never,
      {} as never,
      prisma as never,
    );
    expect(await withPrisma.canView(TASK_ID, { id: CREATOR, permissions: [] })).toBe(true);
    expect(viewers.resolve).not.toHaveBeenCalled();

    // Без prisma: совместимость с unit-моками через freshProjects: true.
    const viewersFallback = {
      resolve: vi.fn().mockResolvedValue({
        id: CREATOR,
        permissions: [],
        subordinateIds: [],
        visibleProjectIds: [],
        hiddenProjectIds: [],
      }),
    };
    const readsFallback = {
      isVisible: vi.fn().mockResolvedValue(true),
      visibleIds: vi.fn().mockResolvedValue([TASK_ID]),
    };
    const withoutPrisma = new TaskChatReaderProvider(
      readsFallback as never,
      {} as never,
      viewersFallback as never,
      {} as never,
    );
    expect(await withoutPrisma.canView(TASK_ID, { id: CREATOR, permissions: [] })).toBe(true);
    expect(viewersFallback.resolve).toHaveBeenCalledWith(
      { id: CREATOR, permissions: [] },
      { freshProjects: true },
    );
    const batch = await withoutPrisma.canViewMany([TASK_ID], { id: CREATOR, permissions: [] });
    expect([...batch]).toEqual([TASK_ID]);
  });

  it('canJoinQuietly: учитывает постоянную видимость, restricted-тип, секретный проект, замок observers и readOnlyFields (#1961)', async () => {
    const baseRow = {
      projectId: 'p-1',
      typeId: 'type-1',
      stageId: 'st-1',
      creatorId: CREATOR,
      confidential: false,
      systemState: 'open',
      deletedAt: null,
      fieldLocks: null as unknown,
    };
    const prisma = {
      task: { findUnique: vi.fn(async () => ({ ...baseRow })) },
    };
    const reads = {
      isVisible: vi.fn<(id: string, where: unknown) => Promise<boolean>>(async () => true),
    };
    const viewers = {
      resolve: vi.fn(async () => ({
        id: 'u-quiet',
        permissions: ['task.view_all'],
        subordinateIds: [],
        visibleProjectIds: ['p-1'],
        hiddenProjectIds: [],
        restrictedTypeIds: ['type-restricted'],
        deciderTaskIds: [TASK_ID],
        pressTaskIds: [TASK_ID],
      })),
    };
    const projects = {
      visibilityOf: vi.fn(async () => 'open' as 'open' | 'secret' | null),
      rolesIn: vi.fn(async () => ({ 'p-1': ['member'] as string[] })),
    };
    const catalog = {
      restrictedTaskTypeIds: vi.fn(async () => ['type-restricted']),
      stagesByIds: vi.fn(async () => [{ id: 'st-1', readOnlyFields: [] as string[] }]),
    };
    const provider = new TaskChatReaderProvider(
      reads as never,
      {} as never,
      viewers as never,
      {} as never,
      prisma as never,
      undefined,
      { isEnabled: vi.fn(async () => true) } as never,
      catalog as never,
      undefined,
      undefined,
      projects as never,
    );
    const actor = { id: 'u-quiet', permissions: ['task.view_all'] };

    // Открытая неконфиденциальная задача без замка: вступить можно.
    expect(await provider.canJoinQuietly(TASK_ID, actor)).toBe(true);
    // Временные ветки (`deciderTaskIds`/`pressTaskIds`) сбрасываются при проверке видимости.
    const whereArg = reads.isVisible.mock.calls[0]?.[1];
    expect(JSON.stringify(whereArg)).not.toContain(TASK_ID);

    // Замок на `observers` запрещает вступление.
    prisma.task.findUnique.mockResolvedValueOnce({
      ...baseRow,
      fieldLocks: {
        observers: {
          editors: 'none',
          lockedAt: '2026-12-01T00:00:00.000Z',
          lockedBy: CREATOR,
          source: { kind: 'creation' },
        },
      },
    });
    expect(await provider.canJoinQuietly(TASK_ID, actor)).toBe(false);

    // Стадия с `readOnlyFields: ['observers']` запрещает вступление.
    catalog.stagesByIds.mockResolvedValueOnce([{ id: 'st-1', readOnlyFields: ['observers'] }]);
    expect(await provider.canJoinQuietly(TASK_ID, actor)).toBe(false);

    // Наблюдатель секретного проекта не может вступить.
    projects.visibilityOf.mockResolvedValueOnce('secret');
    projects.rolesIn.mockResolvedValueOnce({ 'p-1': ['observer'] });
    expect(await provider.canJoinQuietly(TASK_ID, actor)).toBe(false);

    // Задача ограниченного типа (`restrictedTypeIds`) не открывает вступление.
    prisma.task.findUnique.mockResolvedValueOnce({ ...baseRow, typeId: 'type-restricted' });
    expect(await provider.canJoinQuietly(TASK_ID, actor)).toBe(false);

    // Если постоянной видимости нет (видит только как временный decider/press) — false.
    reads.isVisible.mockResolvedValueOnce(false);
    expect(await provider.canJoinQuietly(TASK_ID, actor)).toBe(false);
  });
});
