import { describe, expect, it, vi } from 'vitest';

import type { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { ReportsRepository } from './reports.repository.js';

/** Создаёт моки `PrismaService` и транзакционного клиента `tx` для проверки всех методов репозитория. */
function makeRepoHarness() {
  const prisma = {
    reportFolder: { findUnique: vi.fn(), findMany: vi.fn() },
    report: { findUnique: vi.fn(), findMany: vi.fn() },
    reportFile: { findMany: vi.fn() },
    dashboard: { findUnique: vi.fn() },
    reportFavorite: { findMany: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn() },
  };
  const tx = {
    $executeRaw: vi.fn().mockResolvedValue(1),
    $queryRaw: vi.fn().mockResolvedValue([]),
    reportFolder: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      delete: vi.fn(),
    },
    report: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      delete: vi.fn(),
    },
    dashboard: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), deleteMany: vi.fn() },
    reportShare: { deleteMany: vi.fn(), createMany: vi.fn(), findMany: vi.fn() },
  };
  return {
    repo: new ReportsRepository(prisma as unknown as PrismaService),
    prisma,
    tx,
    txClient: tx as unknown as TransactionClient,
  };
}

/** Юнит-тесты `ReportsRepository` (#1466): блокировки, папки, отчёты, дашборды, права и избранное. */
describe('ReportsRepository (#1466)', () => {
  it('выполняет advisory-лок дерева папок и row-локи отчёта и дашборда', async () => {
    const { repo, tx, txClient } = makeRepoHarness();

    await repo.lockFolderTree(txClient, 'shared', null);
    await repo.lockFolderTree(txClient, 'my', 'u-1');
    expect(tx.$executeRaw).toHaveBeenCalledTimes(2);

    tx.$queryRaw.mockResolvedValueOnce([{ id: 'rep-1' }]).mockResolvedValueOnce([]);
    expect(await repo.lockReport(txClient, 'rep-1')).toEqual({ id: 'rep-1' });
    expect(await repo.lockReport(txClient, 'rep-missing')).toBeNull();

    tx.$queryRaw.mockResolvedValueOnce([{ id: 'dash-1', revision: 4 }]).mockResolvedValueOnce([]);
    expect(await repo.lockDashboard(txClient, 'rep-1')).toEqual({ id: 'dash-1', revision: 4 });
    expect(await repo.lockDashboard(txClient, 'rep-missing')).toBeNull();
  });

  it('работает с папками (findFolderById, listFolders, createFolder, updateFolder, deleteFolderLiftChildren)', async () => {
    const { repo, prisma, tx, txClient } = makeRepoHarness();

    prisma.reportFolder.findUnique.mockResolvedValue({ id: 'f-1' });
    tx.reportFolder.findUnique.mockResolvedValue({ id: 'f-2' });
    expect(await repo.findFolderById('f-1')).toEqual({ id: 'f-1' });
    expect(await repo.findFolderById('f-2', txClient)).toEqual({ id: 'f-2' });

    prisma.reportFolder.findMany.mockResolvedValue([]);
    tx.reportFolder.findMany.mockResolvedValue([{ id: 'f-2' }]);
    await repo.listFolders({ section: 'shared' });
    expect(prisma.reportFolder.findMany).toHaveBeenCalledWith({
      where: { section: 'shared' },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
    expect(await repo.listFolders({ section: 'my' }, txClient)).toEqual([{ id: 'f-2' }]);

    await repo.createFolder(
      { section: 'shared', name: 'Финансы', ownerId: null, parentId: null, sortOrder: 0 },
      txClient,
    );
    expect(tx.reportFolder.create).toHaveBeenCalled();

    await repo.updateFolder('f-1', { name: 'Кадры' }, txClient);
    expect(tx.reportFolder.update).toHaveBeenCalledWith({
      where: { id: 'f-1' },
      data: { name: 'Кадры' },
    });

    await repo.deleteFolderLiftChildren(txClient, 'f-1', 'parent-1');
    expect(tx.reportFolder.updateMany).toHaveBeenCalledWith({
      where: { parentId: 'f-1' },
      data: { parentId: 'parent-1' },
    });
    expect(tx.report.updateMany).toHaveBeenCalledWith({
      where: { folderId: 'f-1' },
      data: { folderId: 'parent-1' },
    });
    expect(tx.reportFolder.delete).toHaveBeenCalledWith({ where: { id: 'f-1' } });
  });

  it('работает с отчётами и привязками файлов (find*, listReports, create/update/deleteReport)', async () => {
    const { repo, prisma, tx, txClient } = makeRepoHarness();

    await repo.findReportById('r-1');
    expect(prisma.report.findUnique).toHaveBeenCalledWith({
      where: { id: 'r-1' },
      include: { shares: true },
    });
    await repo.findReportById('r-1', txClient);
    expect(tx.report.findUnique).toHaveBeenCalled();

    await repo.findReportBySystemCode('sys_tasks');
    expect(prisma.report.findUnique).toHaveBeenCalledWith({
      where: { systemCode: 'sys_tasks' },
      select: { id: true },
    });
    await repo.findReportBySystemCode('sys_tasks', txClient);
    expect(tx.report.findUnique).toHaveBeenCalled();

    expect(await repo.findBoundMediaFileIds('report', 'r-1', [])).toEqual([]);
    expect(prisma.reportFile.findMany).not.toHaveBeenCalled();

    prisma.reportFile.findMany.mockResolvedValueOnce([{ fileId: 'file-1' }]);
    expect(await repo.findBoundMediaFileIds('home', 'default', ['file-1', 'file-2'])).toEqual([
      'file-1',
    ]);

    await repo.findReportFileBindings('file-1');
    expect(prisma.reportFile.findMany).toHaveBeenLastCalledWith({
      where: { ownerScope: 'report', fileId: 'file-1' },
      select: { ownerId: true },
    });

    await repo.listReports({ section: 'shared' });
    expect(prisma.report.findMany).toHaveBeenCalledWith({
      where: { section: 'shared' },
      include: { shares: true },
      orderBy: [{ isSystem: 'desc' }, { updatedAt: 'desc' }],
      take: 500,
    });
    await repo.listReports({ ownerId: 'u-1' }, txClient);
    expect(tx.report.findMany).toHaveBeenCalled();

    await repo.createReport(
      { section: 'my', scopeKind: 'company', ownerId: 'u-1', title: 'Новый' },
      txClient,
    );
    expect(tx.report.create).toHaveBeenCalledWith(
      expect.objectContaining({ include: { shares: true } }),
    );

    await repo.updateReport('r-1', { title: 'Обновлённый' }, txClient);
    expect(tx.report.update).toHaveBeenCalledWith({
      where: { id: 'r-1' },
      data: { title: 'Обновлённый' },
      include: { shares: true },
    });

    await repo.deleteReport(txClient, 'r-1');
    expect(tx.dashboard.deleteMany).toHaveBeenCalledWith({
      where: { scope: 'report', scopeId: 'r-1' },
    });
    expect(tx.report.delete).toHaveBeenCalledWith({ where: { id: 'r-1' } });
  });

  it('работает с дашбордами, правилами доступа и избранным', async () => {
    const { repo, prisma, tx, txClient } = makeRepoHarness();

    await repo.findDashboard('report', 'r-1');
    expect(prisma.dashboard.findUnique).toHaveBeenCalledWith({
      where: { scope_scopeId: { scope: 'report', scopeId: 'r-1' } },
    });
    await repo.findDashboard('home', 'default', txClient);
    expect(tx.dashboard.findUnique).toHaveBeenCalled();

    await repo.upsertDashboard(txClient, {
      reportId: 'r-1',
      schemaVersion: 2,
      revision: 3,
      document: { schemaVersion: 2 },
      updatedBy: 'u-1',
      existingId: 'd-1',
    });
    expect(tx.dashboard.update).toHaveBeenCalledWith({
      where: { id: 'd-1' },
      data: { schemaVersion: 2, revision: 3, document: { schemaVersion: 2 }, updatedBy: 'u-1' },
    });

    await repo.upsertDashboard(txClient, {
      reportId: 'r-2',
      schemaVersion: 2,
      revision: 1,
      document: { schemaVersion: 2 },
      updatedBy: null,
    });
    expect(tx.dashboard.create).toHaveBeenCalledWith({
      data: {
        scope: 'report',
        scopeId: 'r-2',
        schemaVersion: 2,
        revision: 1,
        document: { schemaVersion: 2 },
        updatedBy: null,
      },
    });

    expect(await repo.replaceShares(txClient, 'r-1', [])).toEqual([]);
    expect(tx.reportShare.createMany).not.toHaveBeenCalled();

    tx.reportShare.findMany.mockResolvedValueOnce([{ id: 's-1', reportId: 'r-1' }]);
    const shares = await repo.replaceShares(txClient, 'r-1', [
      { subjectKind: 'user', subjectId: 'u-2', level: 'edit' },
    ]);
    expect(tx.reportShare.createMany).toHaveBeenCalledTimes(1);
    expect(shares).toHaveLength(1);

    prisma.reportFavorite.findMany.mockResolvedValueOnce([
      { reportId: 'r-1' },
      { reportId: 'r-2' },
    ]);
    expect(await repo.favoriteReportIds('u-1')).toEqual(new Set(['r-1', 'r-2']));

    await repo.setFavorite('u-1', 'r-1', true);
    expect(prisma.reportFavorite.upsert).toHaveBeenCalledWith({
      where: { userId_reportId: { userId: 'u-1', reportId: 'r-1' } },
      create: { userId: 'u-1', reportId: 'r-1' },
      update: {},
    });

    await repo.setFavorite('u-1', 'r-1', false);
    expect(prisma.reportFavorite.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'u-1', reportId: 'r-1' },
    });
  });
});
