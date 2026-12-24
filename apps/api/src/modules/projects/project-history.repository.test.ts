import { describe, expect, it, vi } from 'vitest';

import { ProjectHistoryRepository } from './project-history.repository.js';

/** Лента истории и граница секретной эпохи (#748): нижняя граница — seq
 *  последней смены видимости, ключи курсора — по seq. */
describe('ProjectHistoryRepository (#748)', () => {
  it('findPage: keyset сверху и граница раскрытия снизу', async () => {
    const findMany = vi.fn(async () => []);
    const repo = new ProjectHistoryRepository({ event: { findMany } } as never);

    await repo.findPage('p-1', 30n, 10, 15n);

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          aggregateType: 'project',
          aggregateId: 'p-1',
          seq: { lt: 30n, gte: 15n },
        }),
        orderBy: { seq: 'desc' },
        take: 11,
      }),
    );
  });

  it('findPage без границ: фильтр seq пустой, страница та же', async () => {
    const findMany = vi.fn(async () => []);
    const repo = new ProjectHistoryRepository({ event: { findMany } } as never);

    await repo.findPage('p-1', null, 10);

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ seq: {} }) }),
    );
  });

  it('findLastVisibilityChangeSeq: seq последней смены видимости через findMany', async () => {
    const findMany = vi.fn(async () => [
      { seq: 42n, createdAt: new Date('2026-12-01T10:00:00Z'), payload: { audience: ['u-1'] } },
    ]);
    const repo = new ProjectHistoryRepository({ event: { findMany } } as never);

    await expect(repo.findLastVisibilityChangeSeq('p-1')).resolves.toBe(42n);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          aggregateType: 'project',
          aggregateId: 'p-1',
          type: 'project.updated',
          payload: { path: ['fields'], array_contains: ['visibility'] },
        }),
        orderBy: { seq: 'desc' },
        take: 2,
      }),
    );
  });

  it('findLastVisibilityChangeSeq: не было смен видимости — null', async () => {
    const findMany = vi.fn(async () => []);
    const repo = new ProjectHistoryRepository({ event: { findMany } } as never);

    await expect(repo.findLastVisibilityChangeSeq('p-1')).resolves.toBeNull();
  });

  it('findLastVisibilityChange: возвращает createdAt, audience и previousVisibilitySeq', async () => {
    const createdAt = new Date('2026-12-01T10:00:00Z');
    const findMany = vi.fn(async () => [
      { seq: 42n, createdAt, payload: { audience: ['u-1', 123, 'u-2'] } },
      { seq: 15n, createdAt: new Date('2026-11-01T10:00:00Z'), payload: {} },
    ]);
    const repo = new ProjectHistoryRepository({ event: { findMany } } as never);

    await expect(repo.findLastVisibilityChange('p-1')).resolves.toEqual({
      seq: 42n,
      createdAt,
      audience: ['u-1', 'u-2'],
      previousVisibilitySeq: 15n,
    });
  });

  it('wasRemovedAtReveal: определяет снятие пользователя при раскрытии проекта', async () => {
    const findFirst = vi
      .fn()
      .mockResolvedValueOnce({
        payload: { reason: 'visibility', visibility: 'open', changedUserIds: ['u-1', 'u-2'] },
      })
      .mockResolvedValueOnce({
        payload: { reason: 'visibility', visibility: 'secret', changedUserIds: ['u-1'] },
      })
      .mockResolvedValueOnce(null);
    const repo = new ProjectHistoryRepository({ event: { findFirst } } as never);

    await expect(repo.wasRemovedAtReveal('p-1', 'u-2', 42n, 15n)).resolves.toBe(true);
    expect(findFirst).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: expect.objectContaining({
          aggregateType: 'project',
          aggregateId: 'p-1',
          type: 'project.participants_changed',
          seq: { lt: 42n, gt: 15n },
          payload: { path: ['reason'], equals: 'visibility' },
        }),
      }),
    );

    // Событие ухода в secret (не open) не считается снятием при раскрытии.
    await expect(repo.wasRemovedAtReveal('p-1', 'u-1', 42n, null)).resolves.toBe(false);
    expect(findFirst).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: expect.objectContaining({ seq: { lt: 42n } }),
      }),
    );

    await expect(repo.wasRemovedAtReveal('p-1', 'u-1', 42n, null)).resolves.toBe(false);
  });
});
