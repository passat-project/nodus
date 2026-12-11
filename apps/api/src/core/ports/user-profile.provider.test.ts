import { describe, expect, it, vi } from 'vitest';

import { IMMUTABLE_MEDIA_BUCKET_SECONDS } from '../crypto/signed-url.service.js';
import { UserProfileProvider } from './user-profile.provider.js';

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
