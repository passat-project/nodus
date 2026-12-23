import { describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser } from '@nodus/contracts';

import { StorageAdminService } from './storage-admin.service.js';

const ADMIN: AuthUser = {
  id: '55000000-0000-4000-8000-000000000001',
  email: 'admin@nodus.by',
  displayName: 'Админ',
  permissions: [Permission.PORTAL_SETTINGS_MANAGE],
};

describe('StorageAdminService — автосмена раскладки (#1807)', () => {
  it('выполняет fallback для listUsers, listFiles и listTrash при пустой выдаче', async () => {
    const overviewRepo = {
      listUsers: vi.fn(async (q: { q?: string }) =>
        q.q === 'a.puz'
          ? { items: [{ userId: 'u1' }], nextCursor: null, totalCount: 1 }
          : { items: [], nextCursor: null, totalCount: 0 },
      ),
    };
    const queryRepo = {
      listFiles: vi.fn(async (q: { q?: string }) =>
        q.q === 'nod'
          ? { items: [{ id: 'f1' }], nextCursor: null, totalCount: 1, totalBytes: 100 }
          : { items: [], nextCursor: null, totalCount: 0, totalBytes: 0 },
      ),
      listTrash: vi.fn(async (q: { q?: string }) =>
        q.q === 'смета'
          ? { items: [{ id: 't1' }], nextCursor: null, totalCount: 1, totalBytes: 50 }
          : { items: [], nextCursor: null, totalCount: 0, totalBytes: 0 },
      ),
    };
    const indexService = {
      ensureIndexPopulated: vi.fn(async () => undefined),
      indexUnindexedTrashFiles: vi.fn(async () => undefined),
    };

    const service = new StorageAdminService(
      overviewRepo as never,
      queryRepo as never,
      {} as never,
      indexService as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const users = await service.listUsers({ q: 'фюзгя', limit: 20 } as never, ADMIN);
    expect(users.items).toHaveLength(0);
    // Для listUsers fallback выполняется внутри StorageOverviewRepository за 1 SQL без повторного вызова.
    expect(overviewRepo.listUsers).toHaveBeenCalledTimes(1);

    const files = await service.listFiles({ q: 'тщв', limit: 20 } as never, ADMIN);
    expect(files.items).toHaveLength(1);
    expect(queryRepo.listFiles).toHaveBeenCalledTimes(2);

    // На 2-й странице listFiles опирается на totalCount=0 и не делает лишний probe-запрос.
    queryRepo.listFiles.mockClear();
    const filesPage2 = await service.listFiles(
      { q: 'тщв', cursor: '20', limit: 20 } as never,
      ADMIN,
    );
    expect(filesPage2.items).toHaveLength(1);
    expect(queryRepo.listFiles).toHaveBeenCalledTimes(2);

    const trash = await service.listTrash({ q: 'cvtnf', limit: 20 } as never, ADMIN);
    expect(trash.items).toHaveLength(1);
    expect(queryRepo.listTrash).toHaveBeenCalledTimes(2);
  });
});
