import { describe, expect, it, vi } from 'vitest';

import { IMMUTABLE_MEDIA_BUCKET_SECONDS } from '../crypto/signed-url.service.js';
import { UserProfileProvider } from './user-profile.provider.js';

it('передаёт только годовщину, в том числе после смены года и для 29 февраля', async () => {
  const findMany = vi.fn().mockResolvedValue([
    { id: '1', displayName: 'Ян', birthDate: new Date('1988-02-29'), avatarFileId: 'photo' },
    { id: '2', displayName: 'Анна', birthDate: new Date('1999-12-31'), avatarFileId: null },
    { id: '3', displayName: 'Олег', birthDate: new Date('1999-12-30'), avatarFileId: null },
  ]);
  const provider = new UserProfileProvider(
    { user: { findMany } } as never,
    {
      fileContentUrl: () => '/signed',
    } as never,
  );
  expect(await provider.findBirthdaysInRange('2026-12-31', '2027-03-01')).toEqual([
    { date: '2026-12-31', user: { id: '2', displayName: 'Анна', avatarUrl: null } },
    { date: '2027-03-01', user: { id: '1', displayName: 'Ян', avatarUrl: '/signed' } },
  ]);
  expect(findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { status: 'active', birthDate: { not: null } },
    }),
  );
});

describe('UserProfileProvider.listActiveIds (#434)', () => {
  it('снимок активных сотрудников — стабильный порядок ФИО → id', async () => {
    const findMany = vi.fn(async () => [{ id: 'u1' }, { id: 'u2' }]);
    const provider = new UserProfileProvider({ user: { findMany } } as never, {} as never);
    await expect(provider.listActiveIds()).resolves.toEqual(['u1', 'u2']);
    expect(findMany).toHaveBeenCalledWith({
      where: { status: 'active' },
      select: { id: true },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
    });
  });

  it('findFirstActiveAdminId выбирает только действующего админа портала (#1590)', async () => {
    const findFirst = vi.fn(async () => ({ id: 'admin-1' }));
    const provider = new UserProfileProvider({ user: { findFirst } } as never, {} as never);
    await expect(provider.findFirstActiveAdminId()).resolves.toBe('admin-1');
    expect(findFirst).toHaveBeenCalledWith({
      where: {
        status: 'active',
        roles: { some: { role: { code: 'admin' } } },
      },
      select: { id: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  });

  it('findWorkRates возвращает карту ставок с дефолтом 1 и не ходит в БД на пустом списке (#1201)', async () => {
    const findMany = vi.fn(async () => [
      { id: 'u1', workRate: 0.5 },
      { id: 'u2', workRate: null },
    ]);
    const provider = new UserProfileProvider({ user: { findMany } } as never, {} as never);

    expect((await provider.findWorkRates([])).size).toBe(0);
    expect(findMany).not.toHaveBeenCalled();

    const rates = await provider.findWorkRates(['u1', 'u2']);
    expect(rates.get('u1')).toBe(0.5);
    expect(rates.get('u2')).toBe(1);
  });

  it('findIdsByDepartment возвращает активных сотрудников выбранного отдела (#1201)', async () => {
    const findMany = vi.fn(async () => [{ id: 'u1' }]);
    const provider = new UserProfileProvider({ user: { findMany } } as never, {} as never);

    await expect(provider.findIdsByDepartment('dept-1')).resolves.toEqual(['u1']);
    expect(findMany).toHaveBeenCalledWith({
      where: { status: 'active', departmentId: 'dept-1' },
      select: { id: true },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
    });
  });
});

describe('UserProfileProvider.findRefs: TTL аватара (#1325)', () => {
  it('передаёт короткий TTL подписи для Web Push и дефолт — без options', async () => {
    const findMany = vi.fn(async () => [{ id: 'u1', displayName: 'Анна', avatarFileId: 'file-1' }]);
    const fileContentUrl = vi.fn(() => '/api/v1/files/file-1/content?sig=abc');
    const provider = new UserProfileProvider(
      { user: { findMany } } as never,
      { fileContentUrl } as never,
    );

    await provider.findRefs(['u1'], undefined, { avatarTtlSeconds: 1_800 });
    expect(fileContentUrl).toHaveBeenCalledWith('file-1', { ttlSeconds: 1_800 });

    await provider.findRefs(['u1']);
    expect(fileContentUrl).toHaveBeenLastCalledWith('file-1', {
      bucketSeconds: IMMUTABLE_MEDIA_BUCKET_SECONDS,
    });
  });
});

describe('UserProfileProvider — методы уволенных сотрудников (#1686)', () => {
  it('searchAllByDisplayName ищет без фильтра status (вкл. уволенных) с поддержкой многословности и ё↔е (#1964)', async () => {
    const $queryRaw = vi.fn(async (...args: unknown[]) => {
      expect(args.length).toBe(1);
      return [
        { id: 'u-fired', displayName: 'Семёнов Пётр', avatarFileId: null, status: 'deactivated' },
      ];
    });
    const provider = new UserProfileProvider({ $queryRaw } as never, {} as never);

    const refs = await provider.searchAllByDisplayName('Пётр Семенов', 10);
    expect(refs).toEqual([
      { id: 'u-fired', displayName: 'Семёнов Пётр', avatarUrl: null, status: 'deactivated' },
    ]);
    expect($queryRaw).toHaveBeenCalledTimes(1);
    const sqlArg = $queryRaw.mock.calls[0]?.[0] as { sql: string; values: unknown[] };
    expect(sqlArg.sql).not.toContain("status = 'active'");
    expect(sqlArg.sql).toContain("replace(lower(COALESCE(display_name, '')), 'ё', 'е') LIKE");
    expect(sqlArg.values).toContain('%петр%');
    expect(sqlArg.values).toContain('%семенов%');
    expect(sqlArg.values).toContain(10);
  });

  it('findDeactivatedUserIds возвращает только status=deactivated и пропускает пустой вход', async () => {
    const findMany = vi.fn(async () => [{ id: 'u-fired' }]);
    const provider = new UserProfileProvider({ user: { findMany } } as never, {} as never);

    expect(await provider.findDeactivatedUserIds([])).toEqual([]);
    expect(findMany).not.toHaveBeenCalled();

    expect(await provider.findDeactivatedUserIds(['u-active', 'u-fired'])).toEqual(['u-fired']);
    expect(findMany).toHaveBeenCalledWith({
      where: { id: { in: ['u-active', 'u-fired'] }, status: 'deactivated' },
      select: { id: true },
    });
  });

  it('listDeactivatedIds возвращает id всех уволенных сотрудников по возрастанию id', async () => {
    const findMany = vi.fn(async () => [{ id: 'u-1' }, { id: 'u-2' }]);
    const provider = new UserProfileProvider({ user: { findMany } } as never, {} as never);

    expect(await provider.listDeactivatedIds()).toEqual(['u-1', 'u-2']);
    expect(findMany).toHaveBeenCalledWith({
      where: { status: 'deactivated' },
      select: { id: true },
      orderBy: [{ id: 'asc' }],
    });
  });
});
