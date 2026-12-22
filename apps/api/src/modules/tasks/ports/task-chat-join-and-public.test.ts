import { describe, expect, it, vi } from 'vitest';
import { TASK_EVENTS } from '@nodus/contracts';

import { TaskChatReaderProvider } from './task-chat-reader.provider.js';
import { joinTaskAsObserverTx } from './task-chat-join.helper.js';

/** Модульные тесты `TaskChatReaderProvider` и `joinTaskAsObserverTx` (#1711). */
describe('TaskChatReaderProvider & joinTaskAsObserverTx (#1711)', () => {
  const ACTOR = { id: 'u-join', permissions: [] as string[] };

  it('roster фильтрует неактивных сотрудников через userProfiles.filterActiveUserIds', async () => {
    const reads = {
      findLiveRoster: vi.fn(async () => ({
        creatorId: 'u-1',
        assigneeId: 'u-2',
        projectId: null,
        participants: [{ userId: 'u-inactive', role: 'observer' }],
      })),
    };
    const userProfiles = {
      filterActiveUserIds: vi.fn(async () => ['u-1', 'u-2']),
    };
    const provider = new TaskChatReaderProvider(
      reads as never,
      {} as never,
      {} as never,
      {} as never,
      undefined,
      undefined,
      undefined,
      undefined,
      userProfiles as never,
    );
    const roster = await provider.roster('t-1');
    expect(roster?.members.map((m) => m.userId)).toEqual(['u-1', 'u-2']);
  });

  it('nonPublicTaskIds помечает конфиденциальные, удалённые и restricted-типы, оставляя открытые', async () => {
    const prisma = {
      task: {
        findMany: vi.fn(async () => [
          {
            id: 't-open',
            typeId: 'type-open',
            confidential: false,
            deletedAt: null,
            projectId: null,
          },
          {
            id: 't-restr',
            typeId: 'type-restr',
            confidential: false,
            deletedAt: null,
            projectId: null,
          },
        ]),
      },
    };
    const reads = {
      findConfidentialIds: vi.fn(async () => new Set<string>()),
    };
    const catalog = {
      restrictedTaskTypeIds: vi.fn(async () => ['type-restr']),
    };
    const provider = new TaskChatReaderProvider(
      reads as never,
      {} as never,
      {} as never,
      {} as never,
      prisma as never,
      undefined,
      undefined,
      catalog as never,
    );

    const denied = await provider.nonPublicTaskIds(['t-open', 't-restr', 't-missing']);
    expect(denied.has('t-open')).toBe(false);
    expect(denied.has('t-restr')).toBe(true);
    expect(denied.has('t-missing')).toBe(true);
    expect(await provider.nonPublicTaskIds([])).toEqual(new Set());

    // Fail-closed без catalog.restrictedTaskTypeIds.
    const noCatalog = new TaskChatReaderProvider(
      reads as never,
      {} as never,
      {} as never,
      {} as never,
      prisma as never,
    );
    expect(await noCatalog.nonPublicTaskIds(['t-open'])).toEqual(new Set(['t-open']));
  });

  it('joinTaskAsObserverTx отклоняет restricted/closed/confidential и публикует строгий payload при вступлении', async () => {
    const makeTx = (
      row: Record<string, unknown> | null,
      participants: { userId: string }[] = [],
    ) => ({
      $queryRaw: vi.fn(async () => (row ? [row] : [])),
      taskParticipant: {
        findMany: vi.fn(async () => participants),
        upsert: vi.fn(async () => undefined),
      },
    });
    const eventBus = { emit: vi.fn(async () => undefined) };

    const restrictedTx = makeTx({
      number: 1,
      title: 'T',
      project_id: 'p-1',
      type_id: 'type-restr',
      creator_id: 'u-1',
      assignee_id: 'u-2',
      confidential: false,
      system_state: 'open',
      deleted_at: null,
    });
    expect(
      await joinTaskAsObserverTx(
        restrictedTx as never,
        eventBus as never,
        't-1',
        ACTOR.id,
        new Set(['type-restr']),
      ),
    ).toBe('forbidden');

    const alreadyTx = makeTx(
      {
        number: 2,
        title: 'T2',
        project_id: 'p-1',
        type_id: 'type-open',
        creator_id: ACTOR.id,
        assignee_id: 'u-2',
        confidential: false,
        system_state: 'open',
        deleted_at: null,
      },
      [],
    );
    expect(
      await joinTaskAsObserverTx(alreadyTx as never, eventBus as never, 't-2', ACTOR.id, new Set()),
    ).toBe('already_member');

    const closedTx = makeTx({
      number: 3,
      title: 'T3',
      project_id: 'p-1',
      type_id: 'type-open',
      creator_id: 'u-1',
      assignee_id: 'u-2',
      confidential: false,
      system_state: 'closed',
      deleted_at: null,
    });
    expect(
      await joinTaskAsObserverTx(closedTx as never, eventBus as never, 't-3', ACTOR.id, new Set()),
    ).toBe('forbidden');

    const okTx = makeTx(
      {
        number: 42,
        title: 'Кровля',
        project_id: 'p-1',
        type_id: 'type-open',
        creator_id: 'u-1',
        assignee_id: 'u-2',
        confidential: false,
        system_state: 'open',
        deleted_at: null,
      },
      [{ userId: 'u-3' }],
    );
    expect(
      await joinTaskAsObserverTx(okTx as never, eventBus as never, 't-4', ACTOR.id, new Set()),
    ).toBe('joined');
    expect(okTx.taskParticipant.upsert).toHaveBeenCalledTimes(1);
    expect(eventBus.emit).toHaveBeenCalledWith(
      okTx,
      TASK_EVENTS.PARTICIPANTS_CHANGED,
      {
        taskId: 't-4',
        number: 42,
        title: 'Кровля',
        projectId: 'p-1',
        audience: ['u-1', 'u-2', 'u-3', ACTOR.id],
        added: [{ userId: ACTOR.id, role: 'observer' }],
        removed: [],
      },
      { actorId: ACTOR.id, aggregateType: 'task', aggregateId: 't-4' },
    );
  });

  it('TaskChatReaderProvider.joinAsObserver проверяет видимость и делегирует транзакцию', async () => {
    const okTx = {
      $queryRaw: vi.fn(async () => [
        {
          number: 7,
          title: 'Задача',
          project_id: 'p-1',
          type_id: 'type-open',
          creator_id: 'u-1',
          assignee_id: 'u-2',
          confidential: false,
          system_state: 'open',
          deleted_at: null,
        },
      ]),
      taskParticipant: {
        findMany: vi.fn(async () => []),
        upsert: vi.fn(async () => undefined),
      },
    };
    const prisma = {
      $transaction: vi.fn(async <T>(fn: (tx: typeof okTx) => Promise<T>) => fn(okTx)),
    };
    const reads = { isVisible: vi.fn(async () => true) };
    const viewers = {
      resolve: vi.fn(async () => ({
        userId: ACTOR.id,
        departmentIds: [],
        subordinateIds: [],
        permissions: [] as string[],
        canViewAll: false,
        canViewConfidential: false,
        restrictedTypeIds: new Set<string>(),
        hiddenProjectIds: new Set<string>(),
        visibleProjectIds: new Set<string>(),
        aiExcludeConfidential: false,
      })),
    };
    const catalog = { restrictedTaskTypeIds: vi.fn(async () => []) };
    const provider = new TaskChatReaderProvider(
      reads as never,
      {} as never,
      viewers as never,
      {} as never,
      prisma as never,
      undefined,
      { isEnabled: vi.fn(async () => true) } as never,
      catalog as never,
    );
    expect(await provider.joinAsObserver('t-7', ACTOR)).toBe('joined');
  });
});
