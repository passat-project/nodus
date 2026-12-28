import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, TASK_EVENTS, type AuthUser } from '@nodus/contracts';

import { hydrateTaskRelations } from './relations-hydrate.helper.js';
import { RelationsService } from './relations.service.js';

const TX = { tx: true };
const USER = { id: 'alice', displayName: 'Алиса', permissions: [] } as unknown as AuthUser;
const roster = (
  id: string,
  number: number,
  assigneeId: string,
  overrides: Record<string, unknown> = {},
) => ({
  id,
  number,
  title: `Задача ${number}`,
  projectId: null as string | null,
  systemState: 'in_progress',
  confidential: false,
  deletedAt: null as Date | null,
  creatorId: 'alice',
  assigneeId,
  participants: [],
  ...overrides,
});

function setup(
  removed: { fromTaskId: string; toTaskId: string } | null,
  opts: {
    t1?: ReturnType<typeof roster>;
    t2?: ReturnType<typeof roster>;
    projects?: Record<string, unknown>;
    projectRights?: { supplement: ReturnType<typeof vi.fn> };
  } = {},
) {
  const row1 = opts.t1 ?? roster('t1', 7, 'bob');
  const row2 = opts.t2 ?? roster('t2', 8, 'carol');
  const byId = new Map([
    [row1.id, row1],
    [row2.id, row2],
  ]);

  const repo = {
    ensure: vi.fn().mockResolvedValue(true),
    findOfTask: vi.fn().mockResolvedValue(removed),
    removeOfTask: vi.fn().mockResolvedValue(removed),
    lockRelationsGraph: vi.fn().mockResolvedValue(undefined),
    reachesByOrderKinds: vi.fn().mockResolvedValue(false),
    listOutgoing: vi.fn().mockResolvedValue([]),
    listIncoming: vi.fn().mockResolvedValue([]),
  };
  const tasksRepo = {
    findLiveRoster: vi.fn().mockImplementation(async (id: string) => byId.get(id) ?? null),
    findOne: vi.fn().mockImplementation(async (where: { AND: Array<{ id?: string }> }) => {
      const id = where.AND[0]?.id;
      return id ? (byId.get(id) ?? null) : null;
    }),
    lockMany: vi.fn().mockResolvedValue(undefined),
  };
  const query = {
    visibleRow: vi.fn().mockImplementation(async (_u: unknown, id: string) => {
      const found = byId.get(id);
      if (!found) throw new Error('not visible');
      return found;
    }),
    viewer: vi.fn().mockResolvedValue({
      id: USER.id,
      permissions: [],
      subordinateIds: [],
      visibleProjectIds: [],
      hiddenProjectIds: [],
    }),
  };
  const txRunner = {
    run: vi.fn((fn: (tx: unknown) => unknown) => fn(TX)),
    runRetryable: vi.fn((fn: (tx: unknown) => unknown) => fn(TX)),
  };
  const eventBus = { emit: vi.fn() };
  const service = new RelationsService(
    repo as never,
    tasksRepo as never,
    txRunner as never,
    eventBus as never,
    query as never,
    opts.projects as never,
    opts.projectRights as never,
  );
  return { service, eventBus, tasksRepo, repo, query, txRunner };
}

const emitted = (emit: ReturnType<typeof vi.fn>) =>
  emit.mock.calls.map((c) => [c[1], (c[2] as { taskId: string; audience: string[] }).taskId]);

describe('RelationsService', () => {
  it('связь: task.relation_changed по ОБЕИМ карточкам (своя аудитория у каждой)', async () => {
    const { service, eventBus, tasksRepo } = setup(null);
    await service.add(USER, 't1', { toTaskId: 't2', kind: 'relates' } as never);
    expect(tasksRepo.lockMany).toHaveBeenCalledWith(TX, ['t1', 't2']);
    expect(emitted(eventBus.emit)).toEqual([
      [TASK_EVENTS.RELATION_CHANGED, 't1'],
      [TASK_EVENTS.RELATION_CHANGED, 't2'],
    ]);
    expect(eventBus.emit.mock.calls[1]![2].audience).toEqual(['alice', 'carol']);
  });

  it('дубль / обратная пара (ensure=false) выходит БЕЗ эмиссии событий (W3-23)', async () => {
    const { service, eventBus, repo } = setup(null);
    repo.ensure.mockResolvedValueOnce(false);
    await service.add(USER, 't1', { toTaskId: 't2', kind: 'relates' } as never);
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('для relates достаточно canEdit на текущей задаче и видимости второй задачи (#1965)', async () => {
    const { service, repo, eventBus } = setup(null, {
      t2: roster('t2', 8, 'carol', { creatorId: 'dave' }),
    });
    await service.add(USER, 't1', { toTaskId: 't2', kind: 'relates' } as never);
    expect(repo.ensure).toHaveBeenCalled();
    expect(eventBus.emit).toHaveBeenCalledWith(
      TX,
      TASK_EVENTS.RELATION_CHANGED,
      expect.objectContaining({
        taskId: 't1',
        action: 'added',
        kind: 'relates',
        relatedTaskId: 't2',
        relatedTaskNumber: 8,
      }),
      expect.any(Object),
    );
  });

  it('для blocks/precedes по-прежнему требует canEdit на второй стороне (403, W3-23)', async () => {
    const { service, repo } = setup(null, {
      t2: roster('t2', 8, 'carol', { creatorId: 'dave' }),
    });
    await expect(
      service.add(USER, 't1', { toTaskId: 't2', kind: 'blocks' } as never),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    expect(repo.ensure).not.toHaveBeenCalled();
  });

  it('для blocks/precedes берёт lockRelationsGraph до lockMany и запрещает циклы (409, W3-23)', async () => {
    const order: string[] = [];
    const { service, repo, tasksRepo, eventBus } = setup(null);
    repo.lockRelationsGraph.mockImplementation(async () => {
      order.push('lockGraph');
    });
    tasksRepo.lockMany.mockImplementation(async () => {
      order.push('lockMany');
    });
    repo.reachesByOrderKinds.mockResolvedValueOnce(true);

    await expect(
      service.add(USER, 't1', { toTaskId: 't2', kind: 'blocks' } as never),
    ).rejects.toMatchObject({ code: ErrorCode.CONFLICT });

    expect(order).toEqual(['lockGraph', 'lockMany']);
    expect(repo.reachesByOrderKinds).toHaveBeenCalledWith(TX, 't2', 't1');
    expect(repo.ensure).not.toHaveBeenCalled();
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('руководитель проекта получает canEdit через TaskProjectRights.supplement в add и remove (W3-14)', async () => {
    const manager = { id: 'pm', displayName: 'РП', permissions: [] } as unknown as AuthUser;
    const projectRights = {
      supplement: vi.fn(async (roles: Set<string>) => {
        roles.add('creator');
        return roles;
      }),
    };
    const projects = {
      knowledgeStates: vi
        .fn()
        .mockResolvedValue(new Map([['p1', { status: 'active', visibility: 'open', name: 'П' }]])),
      visibilityOf: vi.fn().mockResolvedValue('open'),
      usersWithRoles: vi.fn().mockResolvedValue(['pm']),
    };
    const { service, eventBus } = setup(
      { fromTaskId: 't1', toTaskId: 't2' },
      {
        t1: roster('t1', 7, 'bob', { creatorId: 'other', projectId: 'p1' }),
        t2: roster('t2', 8, 'carol', { creatorId: 'other', projectId: 'p1' }),
        projects,
        projectRights,
      },
    );

    await service.add(manager, 't1', { toTaskId: 't2', kind: 'relates' } as never);
    await service.remove(manager, 't1', 'r1');

    expect(projectRights.supplement).toHaveBeenCalled();
    expect(eventBus.emit).toHaveBeenCalled();
  });

  it('снятие связи со стороны входящей — событие и второй карточке', async () => {
    const { service, eventBus, tasksRepo } = setup({ fromTaskId: 't2', toTaskId: 't1' });
    await service.remove(USER, 't1', 'r1');
    expect(tasksRepo.findLiveRoster).toHaveBeenCalledWith('t2', TX);
    expect(emitted(eventBus.emit)).toEqual([
      [TASK_EVENTS.RELATION_CHANGED, 't1'],
      [TASK_EVENTS.RELATION_CHANGED, 't2'],
    ]);
  });

  it('remove: если живая вторая сторона скрыта — 404 без удаления связи (W3-23)', async () => {
    const { service, tasksRepo, repo, eventBus } = setup({ fromTaskId: 't1', toTaskId: 't2' });
    tasksRepo.findOne.mockImplementation(async (where: { AND: Array<{ id?: string }> }) => {
      const id = where.AND[0]?.id;
      return id === 't1' ? roster('t1', 7, 'bob') : null;
    });

    await expect(service.remove(USER, 't1', 'r1')).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
    expect(repo.removeOfTask).not.toHaveBeenCalled();
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('вторая сторона удалена — событие только своей карточке; нет связи — 404', async () => {
    const gone = setup({ fromTaskId: 't1', toTaskId: 't2' });
    gone.tasksRepo.findLiveRoster.mockResolvedValueOnce(null);
    await gone.service.remove(USER, 't1', 'r1');
    expect(emitted(gone.eventBus.emit)).toEqual([[TASK_EVENTS.RELATION_CHANGED, 't1']]);

    const none = setup(null);
    await expect(none.service.remove(USER, 't1', 'r1')).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
  });

  it('удаление blocks/precedes без canEdit второй стороны запрещено (403, симметрия add/remove, #1965)', async () => {
    const kit = setup({ fromTaskId: 't1', toTaskId: 't2', kind: 'blocks' } as never, {
      t2: roster('t2', 8, 'other', { creatorId: 'other' }),
    });
    await expect(kit.service.remove(USER, 't1', 'r1')).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });
    expect(kit.repo.removeOfTask).not.toHaveBeenCalled();
  });

  it('hydrateTaskRelations батч-обогащает стадии, типы, ответственного и срок', async () => {
    const deadline = new Date('2026-12-30T10:00:00.000Z');
    const items = await hydrateTaskRelations(
      [
        {
          id: 'r1',
          kind: 'relates',
          toTask: {
            id: 't2',
            number: 12,
            title: 'Смежная',
            typeId: 'tp1',
            stageId: 'st1',
            assigneeId: 'u1',
            deadline,
          },
        },
      ],
      [
        {
          id: 'r2',
          kind: 'blocks',
          fromTask: {
            id: 't3',
            number: 13,
            title: 'Блокирующая',
            assigneeId: null,
            deadline: null,
          },
        },
      ],
      {
        stagesByIds: vi.fn(async () => [
          {
            id: 'st1',
            name: 'В работе',
            color: 'info',
            systemState: 'active',
            order: 1,
            outcome: null,
          },
        ]),
        typeRefs: vi.fn(async () => [
          {
            id: 'tp1',
            code: 'default',
            name: 'Задача',
            category: 'task',
            icon: 'star',
            color: 'info',
          },
        ]),
      } as never,
      {
        findRefs: vi.fn(async () => [{ id: 'u1', displayName: 'Алиса', avatarUrl: null }]),
      } as never,
    );

    expect(items).toHaveLength(2);
    expect(items[0]?.task.stage?.name).toBe('В работе');
    expect(items[0]?.task.type?.code).toBe('default');
    expect(items[0]?.task.assignee?.id).toBe('u1');
    expect(items[0]?.task.dueDate).toBe(deadline.toISOString());
    expect(items[1]?.direction).toBe('in');
    expect(items[1]?.task.dueDate).toBeNull();
  });
});
