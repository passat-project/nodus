import { describe, expect, it, vi } from 'vitest';

import {
  getOrLoadOrgRoleCache,
  invalidateAllOrgRoleCaches,
  invalidateOrgRoleCache,
} from './org-role-cache.js';

describe('org-role-cache (#1431)', () => {
  it('кэширует значение, дедуплицирует параллельные запросы (singleflight) и клонирует ответ', async () => {
    const prisma = {};
    let resolveLoader!: (val: string[]) => void;
    const loader = vi.fn(
      () =>
        new Promise<string[]>((resolve) => {
          resolveLoader = resolve;
        }),
    );

    const p1 = getOrLoadOrgRoleCache(prisma, 'org:sub:u1', loader, (arr) => [...arr]);
    const p2 = getOrLoadOrgRoleCache(prisma, 'org:sub:u1', loader, (arr) => [...arr]);
    resolveLoader(['a', 'b']);

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(loader).toHaveBeenCalledTimes(1);
    expect(r1).toEqual(['a', 'b']);
    expect(r2).toEqual(['a', 'b']);

    // Мутация возвращённого массива не портит кэш.
    r1.push('mutated');
    const r3 = await getOrLoadOrgRoleCache(prisma, 'org:sub:u1', loader, (arr) => [...arr]);
    expect(r3).toEqual(['a', 'b']);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('изолирует разные инстансы prisma и сбрасывает кэш точечно и глобально', async () => {
    const prismaA = {};
    const prismaB = {};
    const loaderA = vi.fn(async () => ['a1']);
    const loaderB = vi.fn(async () => ['b1']);

    expect(await getOrLoadOrgRoleCache(prismaA, 'k', loaderA)).toEqual(['a1']);
    expect(await getOrLoadOrgRoleCache(prismaB, 'k', loaderB)).toEqual(['b1']);
    expect(loaderA).toHaveBeenCalledTimes(1);
    expect(loaderB).toHaveBeenCalledTimes(1);

    invalidateOrgRoleCache(prismaA);
    await getOrLoadOrgRoleCache(prismaA, 'k', loaderA);
    await getOrLoadOrgRoleCache(prismaB, 'k', loaderB);
    expect(loaderA).toHaveBeenCalledTimes(2);
    expect(loaderB).toHaveBeenCalledTimes(1);

    invalidateAllOrgRoleCaches();
    await getOrLoadOrgRoleCache(prismaA, 'k', loaderA);
    await getOrLoadOrgRoleCache(prismaB, 'k', loaderB);
    expect(loaderA).toHaveBeenCalledTimes(3);
    expect(loaderB).toHaveBeenCalledTimes(2);
  });

  it('не прилипает к старому inFlight-промису и не отравляет кэш после invalidateAllOrgRoleCaches', async () => {
    const prisma = {};
    let resolveStale!: (val: string[]) => void;
    const staleLoader = vi.fn(
      () =>
        new Promise<string[]>((resolve) => {
          resolveStale = resolve;
        }),
    );
    const freshLoader = vi.fn(async () => ['fresh-perm']);

    const stalePromise = getOrLoadOrgRoleCache(prisma, 'role:perms:u1', staleLoader);
    // Инвалидация во время полёта старого SQL.
    invalidateAllOrgRoleCaches();
    // Новый запрос новой эпохи НЕ должен прилипнуть к stalePromise.
    const freshResult = await getOrLoadOrgRoleCache(prisma, 'role:perms:u1', freshLoader);
    expect(freshResult).toEqual(['fresh-perm']);
    expect(freshLoader).toHaveBeenCalledTimes(1);

    // Завершившийся следом старый SQL не должен перезаписать свежий кэш.
    resolveStale(['revoked-perm']);
    expect(await stalePromise).toEqual(['revoked-perm']);
    expect(await getOrLoadOrgRoleCache(prisma, 'role:perms:u1', freshLoader)).toEqual([
      'fresh-perm',
    ]);
    expect(freshLoader).toHaveBeenCalledTimes(1);
  });

  it('не допускает отравления кэша после локального invalidateOrgRoleCache(prisma) во время in-flight SQL (W17-28)', async () => {
    const prisma = {};
    let resolveStale!: (val: string[]) => void;
    const staleLoader = vi.fn(
      () =>
        new Promise<string[]>((resolve) => {
          resolveStale = resolve;
        }),
    );
    const freshLoader = vi.fn(async () => ['employee']);

    const stalePromise = getOrLoadOrgRoleCache(prisma, 'role:roles:u1', staleLoader);
    // Локальная инвалидация во время полёта старого SQL должна инкрементировать bucket.epoch.
    invalidateOrgRoleCache(prisma);

    resolveStale(['admin']);
    expect(await stalePromise).toEqual(['admin']);

    // Следующий запрос обязан перечитать БД, а не получить отравленный 'admin' из кэша.
    expect(await getOrLoadOrgRoleCache(prisma, 'role:roles:u1', freshLoader)).toEqual(['employee']);
    expect(freshLoader).toHaveBeenCalledTimes(1);
  });
});
