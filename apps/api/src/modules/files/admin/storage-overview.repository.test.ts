import { describe, expect, it, vi } from 'vitest';

import type { PrismaService } from '../../../core/database/prisma.service.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import { StorageOverviewRepository } from './storage-overview.repository.js';

const RAW_USERS = [
  {
    ownerId: '00000000-0000-4000-8000-000000000011',
    filesCount: 5n,
    totalBytes: 5000n,
    directBytes: 4000n,
    workChatsBytes: 1000n,
    docsBytes: 0n,
    largestFileBytes: 3000n,
    largestFileName: 'big.mp4',
    lastUploadAt: new Date('2026-12-10T10:00:00.000Z'),
  },
  {
    ownerId: '00000000-0000-4000-8000-000000000022',
    filesCount: 2n,
    totalBytes: 2000n,
    directBytes: 0n,
    workChatsBytes: 0n,
    docsBytes: 2000n,
    largestFileBytes: 1500n,
    largestFileName: 'doc.pdf',
    lastUploadAt: new Date('2026-12-12T10:00:00.000Z'),
  },
];

/** Собирает StorageOverviewRepository с моками Prisma и UserProfileReader (#1238). */
function makeRepo() {
  const prisma = {
    $queryRaw: vi.fn().mockResolvedValue(RAW_USERS),
  } as unknown as PrismaService;
  const userProfiles = {
    findRefs: vi.fn().mockResolvedValue([
      { id: RAW_USERS[0]!.ownerId, displayName: 'Иванов Иван', avatarUrl: null },
      { id: RAW_USERS[1]!.ownerId, displayName: 'Абрамов Алексей', avatarUrl: '/avatar.png' },
    ]),
    findExportProfiles: vi.fn().mockResolvedValue([
      { id: RAW_USERS[0]!.ownerId, departmentName: 'ГИП' },
      { id: RAW_USERS[1]!.ownerId, departmentName: 'Конструкторы' },
    ]),
  } as unknown as UserProfileReader;
  return { repo: new StorageOverviewRepository(prisma, userProfiles), prisma };
}

describe('StorageOverviewRepository (#1238)', () => {
  it('listUsers фильтрует по directOnly и поисковой строке, сортирует по имени, дате и объёму', async () => {
    const { repo } = makeRepo();

    const byName = await repo.listUsers(
      { sort: 'displayName:asc' as unknown as 'totalBytes:asc', limit: 1 },
      false,
    );
    expect(byName.totalCount).toBe(2);
    expect(byName.items[0]!.displayName).toBe('Абрамов Алексей');
    expect(byName.nextCursor).toBe('1');

    const byDate = await repo.listUsers({ sort: 'lastUploadAt:desc', limit: 10 }, true);
    expect(byDate.items.map((u) => u.displayName)).toEqual(['Абрамов Алексей', 'Иванов Иван']);

    const byBytes = await repo.listUsers({ sort: 'totalBytes:desc', limit: 10 }, false);
    expect(byBytes.items[0]!.displayName).toBe('Иванов Иван');

    const directOnly = await repo.listUsers(
      { sort: 'directBytes:desc', limit: 10, directOnly: true, q: 'гип' },
      false,
    );
    expect(directOnly.totalCount).toBe(1);
    expect(directOnly.items[0]!.directBytes).toBe(4000);
  });

  it('listUsers применяет автосмену раскладки in-memory за ровно один SQL-запрос (#1807)', async () => {
    const { repo, prisma } = makeRepo();

    // 'ubg' в QWERTY = 'гип' в ЙЦУКЕН (отдел), 'bdfyjd' = 'иванов' (ФИО).
    const byDept = await repo.listUsers({ sort: 'totalBytes:desc', limit: 10, q: 'ubg' }, false);
    expect(byDept.totalCount).toBe(1);
    expect(byDept.items[0]!.displayName).toBe('Иванов Иван');
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);

    vi.mocked(prisma.$queryRaw).mockClear();
    const byName = await repo.listUsers({ sort: 'totalBytes:desc', limit: 10, q: 'bdfyjd' }, false);
    expect(byName.totalCount).toBe(1);
    expect(byName.items[0]!.displayName).toBe('Иванов Иван');
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('readUserTotals и sumReclaimableBytesByFileIds корректно приводят bigint-агрегаты к числам', async () => {
    const { repo, prisma } = makeRepo();
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([{ totalBytes: 9000n, directBytes: 3000n }]);
    expect(await repo.readUserTotals(RAW_USERS[0]!.ownerId)).toEqual({
      totalBytes: 9000,
      directBytes: 3000,
    });

    expect(await repo.sumReclaimableBytesByFileIds([])).toEqual({ count: 0, bytes: 0 });
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([
      { cnt: 2n, casBytes: 3000n, legacyBytes: 1096n },
    ]);
    expect(await repo.sumReclaimableBytesByFileIds(['f1', 'f1', 'f2'])).toEqual({
      count: 2,
      bytes: 4096,
    });
  });
});
