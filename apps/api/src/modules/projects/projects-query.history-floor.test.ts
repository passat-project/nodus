import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@nodus/contracts';

import { ProjectsQueryService } from './projects-query.service.js';

const ID = '00000000-0000-4000-8000-000000000001';
const ACTOR = '00000000-0000-4000-8000-0000000000a1';

/** Создаёт тестового пользователя с указанным набором прав. */
function user(id: string, permissions: string[] = []): AuthUser {
  return { id, email: 'u@nodus.by', displayName: 'u', permissions };
}

/** Создаёт краткую ссылку профиля пользователя для ответов истории. */
function ref(id: string) {
  return { id, displayName: `user-${id.slice(-2)}`, avatarUrl: null };
}

describe('ProjectsQueryService.history — граница видимости после раскрытия (#748)', () => {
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

    // Участник, добавленный позже или в ту же миллисекунду раскрытия, а также task-участник видят только с 15n.
    participantsRepo.rowsOfProject.mockResolvedValueOnce([
      {
        userId: ACTOR,
        source: 'member',
        observerKind: null,
        createdAt: new Date('2026-11-09T10:00:00.000Z'),
      },
      {
        userId: ACTOR,
        source: 'task',
        observerKind: null,
        createdAt: new Date('2026-11-07T10:00:00.000Z'),
      },
    ]);
    await service.history(user(ACTOR), ID, null, 10);
    expect(historyRepo.findPage).toHaveBeenLastCalledWith(ID, null, 10, 15n);

    // Если reveal.audience не пустой, но актора в нём нет — fallback по rowsOfProject не снимает границу.
    historyRepo.findLastVisibilityChange.mockResolvedValueOnce({
      seq: 15n,
      createdAt: revealAt,
      audience: ['other-user'],
      previousVisibilitySeq: null,
    });
    participantsRepo.rowsOfProject.mockClear();
    await service.history(user(ACTOR), ID, null, 10);
    expect(participantsRepo.rowsOfProject).not.toHaveBeenCalled();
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
