import { ErrorCode, Permission, type AuthUser } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { Prisma } from '../../generated/prisma/client.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { ReportFoldersService } from './report-folders.service.js';

const USER: AuthUser = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'u@nodus.local',
  displayName: 'Иван',
  permissions: [Permission.REPORTS_MANAGE_SHARED],
};

function makeFolder(overrides: Record<string, unknown> = {}) {
  return {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    section: 'shared',
    ownerId: null,
    parentId: null,
    name: 'Папка 1',
    sortOrder: 0,
    ...overrides,
  };
}

describe('ReportFoldersService', () => {
  const txRunner = { run: vi.fn((fn: (tx: unknown) => Promise<unknown>) => fn({})) };
  const eventBus = { emit: vi.fn().mockResolvedValue(undefined) };

  function makeRepo(overrides: Record<string, unknown> = {}) {
    return {
      lockFolderTree: vi.fn().mockResolvedValue(undefined),
      listFolders: vi.fn().mockResolvedValue([]),
      createFolder: vi.fn().mockResolvedValue(makeFolder()),
      findFolderById: vi.fn().mockResolvedValue(makeFolder()),
      updateFolder: vi.fn().mockResolvedValue(makeFolder({ name: 'Новое' })),
      deleteFolderLiftChildren: vi.fn().mockResolvedValue(undefined),
      ...overrides,
    };
  }

  it('создаёт папку, проверяет родителя, лимит глубины и дубль имени P2002', async () => {
    const repo = makeRepo();
    const svc = new ReportFoldersService(repo as never, txRunner as never, eventBus as never);

    const created = await svc.create({ section: 'shared', name: ' Новая ' }, USER);
    expect(created.canManage).toBe(true);
    expect(eventBus.emit).toHaveBeenCalled();

    // Несуществующий родитель → 404
    await expect(
      svc.create(
        { section: 'shared', name: 'Дочерняя', parentId: '99999999-9999-4999-8999-999999999999' },
        USER,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.REPORT_FOLDER_NOT_FOUND });

    // Дубль имени (Prisma P2002) → 409 REPORT_FOLDER_NAME_TAKEN
    const p2002 = new Prisma.PrismaClientKnownRequestError('dup', {
      code: 'P2002',
      clientVersion: '7',
    });
    repo.createFolder.mockRejectedValueOnce(p2002);
    await expect(svc.create({ section: 'shared', name: 'Дубль' }, USER)).rejects.toMatchObject({
      code: ErrorCode.REPORT_FOLDER_NAME_TAKEN,
    });
  });

  it('update переносит папку, блокирует цикл и превышение глубины > 5', async () => {
    const f1 = makeFolder({ id: 'f1', parentId: null });
    const f2 = makeFolder({ id: 'f2', parentId: 'f1' });
    const f3 = makeFolder({ id: 'f3', parentId: 'f2' });
    const f4 = makeFolder({ id: 'f4', parentId: 'f3' });
    const f5 = makeFolder({ id: 'f5', parentId: 'f4' });
    const f6 = makeFolder({ id: 'f6', parentId: null });
    const repo = makeRepo({
      findFolderById: vi.fn().mockResolvedValue(f1),
      listFolders: vi.fn().mockResolvedValue([f1, f2, f3, f4, f5, f6]),
    });
    const svc = new ReportFoldersService(repo as never, txRunner as never, eventBus as never);

    // Цикл (в потомка f2) → 422 REPORT_FOLDER_CYCLE
    await expect(svc.update('f1', { parentId: 'f2' }, USER)).rejects.toMatchObject({
      code: ErrorCode.REPORT_FOLDER_CYCLE,
    });

    // Целевая папка не найдена → 404
    await expect(svc.update('f1', { parentId: 'missing' }, USER)).rejects.toMatchObject({
      code: ErrorCode.REPORT_FOLDER_NOT_FOUND,
    });

    // Перенос f6 (высота 1) в f5 (глубина 5) → глубина 6 > 5 → 422
    repo.findFolderById.mockResolvedValue(f6);
    await expect(svc.update('f6', { parentId: 'f5' }, USER)).rejects.toMatchObject({
      code: ErrorCode.REPORT_FOLDER_DEPTH_LIMIT,
    });

    // Успешный перенос f6 в f1
    const updated = await svc.update('f6', { name: 'Переименовано', parentId: 'f1' }, USER);
    expect(updated.name).toBe('Новое');

    // P2002 на update → 409
    repo.updateFolder.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: '7' }),
    );
    await expect(svc.update('f6', { name: 'Дубль' }, USER)).rejects.toThrow(DomainException);
  });

  it('delete переносит детей вверх и отклоняет чужую личную папку (404)', async () => {
    const repo = makeRepo({
      findFolderById: vi
        .fn()
        .mockResolvedValue(makeFolder({ section: 'personal', ownerId: 'other-user-id' })),
    });
    const svc = new ReportFoldersService(repo as never, txRunner as never, eventBus as never);
    await expect(svc.delete('f1', USER)).rejects.toMatchObject({
      code: ErrorCode.REPORT_FOLDER_NOT_FOUND,
    });

    repo.findFolderById.mockResolvedValue(makeFolder({ id: 'f1', parentId: 'p1' }));
    await svc.delete('f1', USER);
    expect(repo.deleteFolderLiftChildren).toHaveBeenCalledWith(expect.anything(), 'f1', 'p1');
  });
});
