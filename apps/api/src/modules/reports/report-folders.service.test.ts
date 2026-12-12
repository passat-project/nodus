import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, Permission, type AuthUser } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import type { TransactionRunner } from '../../core/database/transaction-runner.js';
import type { EventBus } from '../../core/events/event-bus.js';
import { ReportFoldersService } from './report-folders.service.js';
import type { ReportFolderRecord, ReportsRepository } from './reports.repository.js';

const USER_1: AuthUser = {
  id: '00000000-0000-4000-8000-0000000000a1',
  email: 'a@nodus.local',
  displayName: 'Иванов И.И.',
  permissions: [],
};

const USER_MANAGER: AuthUser = {
  ...USER_1,
  id: '00000000-0000-4000-8000-0000000000a2',
  permissions: [Permission.REPORTS_MANAGE_SHARED],
};

function folder(
  id: string,
  parentId: string | null,
  section = 'personal',
  ownerId: string | null = USER_1.id,
): ReportFolderRecord {
  const now = new Date();
  return {
    id,
    section,
    ownerId,
    parentId,
    name: `Папка ${id}`,
    sortOrder: 0,
    createdAt: now,
    updatedAt: now,
  };
}

function makeHarness(initial: ReportFolderRecord[]) {
  let rows = [...initial];
  const repo = {
    lockFolderTree: vi.fn(async () => undefined),
    findFolderById: vi.fn(async (id: string) => rows.find((r) => r.id === id) ?? null),
    listFolders: vi.fn(async () => [...rows]),
    createFolder: vi.fn(async (data: Partial<ReportFolderRecord>) => {
      const created = folder('new-id', data.parentId ?? null, data.section, data.ownerId ?? null);
      created.name = data.name ?? created.name;
      rows.push(created);
      return created;
    }),
    updateFolder: vi.fn(async (id: string, data: Partial<ReportFolderRecord>) => {
      const idx = rows.findIndex((r) => r.id === id);
      rows[idx] = { ...rows[idx]!, ...data };
      return rows[idx]!;
    }),
    deleteFolderLiftChildren: vi.fn(
      async (_tx: unknown, id: string, newParentId: string | null) => {
        rows = rows
          .filter((r) => r.id !== id)
          .map((r) => (r.parentId === id ? { ...r, parentId: newParentId } : r));
      },
    ),
  } as unknown as ReportsRepository;

  const txRunner = {
    run: vi.fn(async <T>(fn: (tx: unknown) => Promise<T>) => fn({})),
  } as unknown as TransactionRunner;

  const eventBus = { emit: vi.fn(async () => undefined) } as unknown as EventBus;
  return {
    service: new ReportFoldersService(repo, txRunner, eventBus),
    repo,
    eventBus,
    getRows: () => rows,
  };
}

/** Юнит-тесты `ReportFoldersService` (#1466): глубина ≤ 5, циклы A↔B, перенос детей, дубликаты 409. */
describe('ReportFoldersService (#1466)', () => {
  it('запрещает вложенность глубже 5 уровней (422 REPORT_FOLDER_DEPTH_LIMIT)', async () => {
    const { service } = makeHarness([
      folder('f1', null),
      folder('f2', 'f1'),
      folder('f3', 'f2'),
      folder('f4', 'f3'),
      folder('f5', 'f4'),
    ]);
    await expect(
      service.create({ section: 'personal', parentId: 'f5', name: 'Шестой уровень' }, USER_1),
    ).rejects.toMatchObject({ code: ErrorCode.REPORT_FOLDER_DEPTH_LIMIT });
  });

  it('запрещает перенос папки внутрь своего потомка (цикл A↔B → 422 REPORT_FOLDER_CYCLE)', async () => {
    const { service } = makeHarness([folder('a', null), folder('b', 'a')]);
    await expect(service.update('a', { parentId: 'b' }, USER_1)).rejects.toMatchObject({
      code: ErrorCode.REPORT_FOLDER_CYCLE,
    });
  });

  it('при удалении папки переносит дочерние папки на уровень выше (parentId)', async () => {
    const { service, repo, getRows } = makeHarness([
      folder('root', null),
      folder('mid', 'root'),
      folder('leaf', 'mid'),
    ]);
    await service.delete('mid', USER_1);
    expect(repo.deleteFolderLiftChildren).toHaveBeenCalledWith({}, 'mid', 'root');
    expect(getRows().find((r) => r.id === 'leaf')?.parentId).toBe('root');
  });

  it('переводит конфликт уникального имени P2002 в 409 REPORT_FOLDER_NAME_TAKEN', async () => {
    const { service, repo } = makeHarness([]);
    vi.mocked(repo.createFolder).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Unique constraint', {
        code: 'P2002',
        clientVersion: '7.0.0',
      }),
    );
    await expect(
      service.create({ section: 'shared', name: 'Финансы' }, USER_MANAGER),
    ).rejects.toMatchObject({ code: ErrorCode.REPORT_FOLDER_NAME_TAKEN });
  });

  it('не даёт обычному сотруднику создавать папки в разделе shared (403)', async () => {
    const { service } = makeHarness([]);
    await expect(
      service.create({ section: 'shared', name: 'Общая' }, USER_1),
    ).rejects.toMatchObject({ code: ErrorCode.REPORT_FORBIDDEN });
  });
});
