import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@nodus/contracts';

import { ProjectsQueryService } from './projects-query.service.js';

const ID = '00000000-0000-4000-8000-000000000001';
const ACTOR = '00000000-0000-4000-8000-0000000000a1';
const MEMBER = '00000000-0000-4000-8000-0000000000a2';
const EXTRA = '00000000-0000-4000-8000-0000000000a3';

function user(id: string, permissions: string[] = []): AuthUser {
  return { id, email: 'u@nodus.by', displayName: 'u', permissions };
}

function ref(id: string) {
  return { id, displayName: `user-${id.slice(-2)}`, avatarUrl: null };
}

describe('ProjectsQueryService.history (#52)', () => {
  const repo = { findById: vi.fn(), findPage: vi.fn() };
  const participantsRepo = { hasRow: vi.fn(), rowsOfProject: vi.fn() };
  const historyRepo = {
    findPage: vi.fn(),
    findLastVisibilityChange: vi.fn(),
    wasRemovedAtReveal: vi.fn(),
    findLastVisibilityChangeSeq: vi.fn(),
  };
  const mapper = { toDetail: vi.fn(), toListItems: vi.fn() };
  const profiles = { findRefs: vi.fn() };

  const service = new ProjectsQueryService(
    repo as never,
    participantsRepo as never,
    historyRepo as never,
    mapper as never,
    profiles as never,
  );

  beforeEach(() => {
    vi.clearAllMocks();
    repo.findById.mockResolvedValue({ id: ID, visibility: 'open' });
    participantsRepo.hasRow.mockResolvedValue(false);
    participantsRepo.rowsOfProject.mockResolvedValue([]);
    historyRepo.findLastVisibilityChange.mockResolvedValue(null);
    historyRepo.wasRemovedAtReveal.mockResolvedValue(false);
    historyRepo.findLastVisibilityChangeSeq.mockResolvedValue(null);
    profiles.findRefs.mockImplementation(async (ids: string[]) => ids.map(ref));
  });

  it('outbox-события агрегата → лента: created / status_changed / participants_changed', async () => {
    historyRepo.findPage.mockResolvedValue([
      {
        id: 'e-3',
        type: 'project.participants_changed',
        actorId: ACTOR,
        payload: { projectId: ID, changedUserIds: [MEMBER] },
        createdAt: new Date('2026-11-07T10:00:00.000Z'),
        seq: 30n,
      },
      {
        id: 'e-2',
        type: 'project.updated',
        actorId: ACTOR,
        payload: { projectId: ID, fields: ['status'], status: 'completed' },
        createdAt: new Date('2026-11-06T10:00:00.000Z'),
        seq: 20n,
      },
      {
        id: 'e-1',
        type: 'project.created',
        actorId: null,
        payload: { projectId: ID, name: 'Тендер УП' },
        createdAt: new Date('2026-11-05T10:00:00.000Z'),
        seq: 10n,
      },
    ]);

    const page = await service.history(user(ACTOR), ID, null, 10);

    expect(page.nextCursor).toBeNull();
    expect(page.items.map((item) => item.kind)).toEqual([
      'participants_changed',
      'status_changed',
      'created',
    ]);
    expect(page.items[0]?.users).toEqual([ref(MEMBER)]);
    // Запись старого формата: семантики нет, клиент рендерит сводку по людям.
    expect(page.items[0]?.members).toEqual([]);
    expect(page.items[0]?.reason).toBeNull();
    expect(page.items[0]?.visibility).toBeNull();
    expect(page.items[1]?.status).toBe('completed');
    expect(page.items[1]?.actor).toEqual(ref(ACTOR));
    expect(page.items[2]?.name).toBe('Тендер УП');
    expect(page.items[2]?.actor).toBeNull();
    expect(page.items[2]?.automatic).toBe(false);
  });

  it('пересчёт формулы — automatic: история пометит «Автоматически» (#699)', async () => {
    historyRepo.findPage.mockResolvedValue([
      {
        id: 'e-1',
        type: 'project.updated',
        actorId: ACTOR,
        payload: { projectId: ID, fields: ['cf.f-1'], automatic: true },
        createdAt: new Date('2026-11-08T10:00:00.000Z'),
        seq: 10n,
      },
    ]);
    const page = await service.history(user(ACTOR), ID, null, 10);
    expect(page.items[0]?.automatic).toBe(true);
    expect(page.items[0]?.fields).toEqual(['cf.f-1']);
  });

  it('семантика состава (#699): действия, причина и направление видимости', async () => {
    historyRepo.findPage.mockResolvedValue([
      {
        id: 'e-2',
        type: 'project.participants_changed',
        actorId: ACTOR,
        payload: {
          projectId: ID,
          changedUserIds: [MEMBER],
          reason: 'manual',
          changes: [{ userId: MEMBER, action: 'role_changed', from: 'observer', to: 'member' }],
        },
        createdAt: new Date('2026-11-08T10:00:00.000Z'),
        seq: 20n,
      },
      {
        id: 'e-1',
        type: 'project.participants_changed',
        actorId: null,
        payload: {
          projectId: ID,
          changedUserIds: [EXTRA],
          reason: 'visibility',
          visibility: 'secret',
          changes: [{ userId: EXTRA, action: 'removed', from: 'task', to: null }],
        },
        createdAt: new Date('2026-11-07T10:00:00.000Z'),
        seq: 10n,
      },
    ]);

    const page = await service.history(user(ACTOR), ID, null, 10);

    expect(page.items[0]?.reason).toBe('manual');
    expect(page.items[0]?.members).toEqual([
      { user: ref(MEMBER), action: 'role_changed', from: 'observer', to: 'member' },
    ]);
    expect(page.items[1]?.reason).toBe('visibility');
    expect(page.items[1]?.visibility).toBe('secret');
    expect(page.items[1]?.members).toEqual([
      { user: ref(EXTRA), action: 'removed', from: 'task', to: null },
    ]);
  });

  it('есть лишняя строка — nextCursor по seq последней страницы', async () => {
    const rows = [1, 2, 3].map((n) => ({
      id: `e-${n}`,
      type: 'project.updated',
      actorId: ACTOR,
      payload: { projectId: ID, fields: ['name'] },
      createdAt: new Date('2026-11-07T10:00:00.000Z'),
      seq: BigInt(100 - n),
    }));
    historyRepo.findPage.mockResolvedValue(rows);

    const page = await service.history(user(ACTOR), ID, null, 2);
    expect(page.items).toHaveLength(2);
    expect(page.nextCursor).not.toBeNull();
  });

  it('секретный проект не-участнику → 404 (лента не оракул существования)', async () => {
    repo.findById.mockResolvedValue({ id: ID, visibility: 'secret' });
    participantsRepo.hasRow.mockResolvedValue(false);
    await expect(service.history(user(ACTOR), ID, null, 10)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('открытый бывший секретным: не-участник видит ленту с последнего раскрытия (#748)', async () => {
    historyRepo.findLastVisibilityChange.mockResolvedValue({
      seq: 15n,
      createdAt: new Date('2026-11-08T10:00:00.000Z'),
      audience: [],
      previousVisibilitySeq: null,
    });
    historyRepo.findPage.mockResolvedValue([]);

    await service.history(user(ACTOR), ID, null, 10);

    expect(historyRepo.findPage).toHaveBeenCalledWith(ID, null, 10, 15n);
  });

  it('участник открытого проекта (createdAt <= reveal.createdAt, не joined) видит полную историю (#748)', async () => {
    const revealAt = new Date('2026-11-08T10:00:00.000Z');
    historyRepo.findLastVisibilityChange.mockResolvedValue({
      seq: 15n,
      createdAt: revealAt,
      audience: [],
      previousVisibilitySeq: null,
    });
    participantsRepo.rowsOfProject.mockResolvedValue([
      {
        userId: ACTOR,
        source: 'member',
        observerKind: null,
        createdAt: new Date('2026-11-07T10:00:00.000Z'),
      },
    ]);
    historyRepo.findPage.mockResolvedValue([]);

    await service.history(user(ACTOR), ID, null, 10);

    expect(historyRepo.findPage).toHaveBeenCalledWith(ID, null, 10, null);
  });

  it('observer (joined) и участник, добавленный ПОСЛЕ reveal.createdAt, не снимают minSeq (#748)', async () => {
    const revealAt = new Date('2026-11-08T10:00:00.000Z');
    historyRepo.findLastVisibilityChange.mockResolvedValue({
      seq: 15n,
      createdAt: revealAt,
      audience: [],
      previousVisibilitySeq: null,
    });
    historyRepo.findPage.mockResolvedValue([]);

    // Самостоятельно вступивший наблюдатель с ранним createdAt не снимает границу.
    participantsRepo.rowsOfProject.mockResolvedValueOnce([
      {
        userId: ACTOR,
        source: 'observer',
        observerKind: 'joined',
        createdAt: new Date('2026-11-07T10:00:00.000Z'),
      },
    ]);
    await service.history(user(ACTOR), ID, null, 10);
    expect(historyRepo.findPage).toHaveBeenLastCalledWith(ID, null, 10, 15n);

    // Участник, добавленный позже раскрытия проекта, также видит только с 15n.
    participantsRepo.rowsOfProject.mockResolvedValueOnce([
      {
        userId: ACTOR,
        source: 'member',
        observerKind: null,
        createdAt: new Date('2026-11-09T10:00:00.000Z'),
      },
    ]);
    await service.history(user(ACTOR), ID, null, 10);
    expect(historyRepo.findPage).toHaveBeenLastCalledWith(ID, null, 10, 15n);
  });

  it('участник из reveal.audience или снятый при раскрытии (wasRemovedAtReveal) видит полную историю (#748)', async () => {
    const revealAt = new Date('2026-11-08T10:00:00.000Z');
    historyRepo.findLastVisibilityChange.mockResolvedValueOnce({
      seq: 15n,
      createdAt: revealAt,
      audience: [ACTOR],
      previousVisibilitySeq: 5n,
    });
    historyRepo.findPage.mockResolvedValue([]);

    await service.history(user(ACTOR), ID, null, 10);
    expect(historyRepo.findPage).toHaveBeenLastCalledWith(ID, null, 10, null);
    expect(historyRepo.wasRemovedAtReveal).not.toHaveBeenCalled();

    historyRepo.findLastVisibilityChange.mockResolvedValueOnce({
      seq: 15n,
      createdAt: revealAt,
      audience: [],
      previousVisibilitySeq: 5n,
    });
    historyRepo.wasRemovedAtReveal.mockResolvedValueOnce(true);

    await service.history(user(ACTOR), ID, null, 10);
    expect(historyRepo.wasRemovedAtReveal).toHaveBeenCalledWith(ID, ACTOR, 15n, 5n);
    expect(historyRepo.findPage).toHaveBeenLastCalledWith(ID, null, 10, null);
  });

  it('project.view_secret, без смен видимости и секретный проект участнику (#748)', async () => {
    historyRepo.findPage.mockResolvedValue([]);

    await service.history(user(ACTOR, ['project.view_secret']), ID, null, 10);
    expect(historyRepo.findLastVisibilityChange).not.toHaveBeenCalled();
    expect(historyRepo.findPage).toHaveBeenLastCalledWith(ID, null, 10, null);

    historyRepo.findLastVisibilityChange.mockResolvedValueOnce(null);
    await service.history(user(ACTOR), ID, null, 10);
    expect(historyRepo.findPage).toHaveBeenLastCalledWith(ID, null, 10, null);

    repo.findById.mockResolvedValue({ id: ID, visibility: 'secret' });
    participantsRepo.hasRow.mockResolvedValue(true);
    historyRepo.findLastVisibilityChange.mockClear();
    await service.history(user(ACTOR), ID, null, 10);
    expect(historyRepo.findLastVisibilityChange).not.toHaveBeenCalled();
    expect(historyRepo.findPage).toHaveBeenLastCalledWith(ID, null, 10, null);
  });
});

describe('ProjectsQueryService.list — fallback раскладки (#1807)', () => {
  it('при 0 проектов по search переключается на альтернативную раскладку, а при успехе делает 1 вызов', async () => {
    const repo = {
      participantProjectIds: vi.fn().mockResolvedValue([]),
      findPage: vi.fn(),
    };
    const participantsRepo = { rowsOfProjects: vi.fn().mockResolvedValue([]) };
    const mapper = {
      toListItems: vi.fn(async (items: { row: { id: string } }[]) =>
        items.map((i) => ({ id: i.row.id })),
      ),
    };
    const service = new ProjectsQueryService(
      repo as never,
      participantsRepo as never,
      {} as never,
      mapper as never,
      {} as never,
    );

    const row = { id: ID, updatedAt: new Date('2026-12-01T10:00:00.000Z') };
    // 1. 0 → fallback находит проект.
    repo.findPage.mockResolvedValueOnce([]).mockResolvedValueOnce([row]);
    const res = await service.list(user(ACTOR), {
      limit: 20,
      scope: 'all',
      archived: 'exclude',
      search: 'ghbdtn',
    });
    expect(res.items).toEqual([expect.objectContaining({ id: ID })]);
    expect(repo.findPage).toHaveBeenCalledTimes(2);
    expect(repo.findPage).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ search: 'ghbdtn' }),
      null,
      20,
    );
    expect(repo.findPage).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ search: 'привет' }),
      null,
      20,
    );

    // 2. Успешный запрос → 1 вызов без повтора.
    repo.findPage.mockReset().mockResolvedValueOnce([row]);
    const direct = await service.list(user(ACTOR), {
      limit: 20,
      scope: 'all',
      archived: 'exclude',
      search: 'привет',
    });
    expect(direct.items).toEqual([expect.objectContaining({ id: ID })]);
    expect(repo.findPage).toHaveBeenCalledTimes(1);
  });
});
