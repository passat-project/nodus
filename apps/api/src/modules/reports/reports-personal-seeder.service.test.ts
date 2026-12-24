import { describe, expect, it, vi } from 'vitest';
import { PERSONAL_LABOR_TEMPLATE_CODE, defaultPersonalLaborReportDocument } from '@nodus/contracts';

import type {
  TransactionClient,
  TransactionRunner,
} from '../../core/database/transaction-runner.js';
import { ReportsPersonalSeederService } from './reports-personal-seeder.service.js';
import type { ReportsRepository } from './reports.repository.js';

const USER_ID = '00000000-0000-4000-8000-000000000101';

/** Юнит-тесты идемпотентного автопосева личного отчёта «Мои трудозатраты» (#1843, ADR-0021). */
describe('ReportsPersonalSeederService (#1843)', () => {
  const txRunner = {
    run: vi.fn(async <T>(fn: (tx: TransactionClient) => Promise<T>) => fn({} as TransactionClient)),
  } as unknown as TransactionRunner;

  it('создаёт личный отчёт «Мои трудозатраты» с рамкой personal при первом открытии и кэширует метку', async () => {
    const createReport = vi.fn(async () => ({ id: 'rep-new-1' }));
    const upsertDashboard = vi.fn(async () => ({ id: 'dash-1', revision: 1 }));
    const repo = {
      hasPersonalSeed: vi.fn(async () => false),
      claimPersonalSeed: vi.fn(async () => true),
      findReportBySystemCode: vi.fn(async () => null),
      findReportById: vi.fn(async () => null),
      findDashboard: vi.fn(async () => null),
      createReport,
      upsertDashboard,
    } as unknown as ReportsRepository;

    const seeder = new ReportsPersonalSeederService(repo, txRunner);
    expect(await seeder.ensurePersonalDefaultReports(USER_ID)).toBe(true);
    expect(repo.claimPersonalSeed).toHaveBeenCalledWith(
      expect.anything(),
      USER_ID,
      PERSONAL_LABOR_TEMPLATE_CODE,
    );
    expect(createReport).toHaveBeenCalledWith(
      expect.objectContaining({
        section: 'personal',
        scopeKind: 'personal',
        ownerId: USER_ID,
        title: 'Мои трудозатраты',
        isSystem: false,
      }),
      expect.anything(),
    );
    expect(upsertDashboard).toHaveBeenCalledTimes(1);

    // Повторный вызов попадает в in-memory кэш (0 лишних SQL-запросов).
    expect(await seeder.ensurePersonalDefaultReports(USER_ID)).toBe(false);
    expect(repo.hasPersonalSeed).toHaveBeenCalledTimes(1);
    expect(createReport).toHaveBeenCalledTimes(1);
  });

  it('не воскрешает удалённый отчёт, если метка уже существует в БД, и защищён от гонки параллельных вкладок', async () => {
    const createReport = vi.fn();
    const repoAlreadySeeded = {
      hasPersonalSeed: vi.fn(async () => true),
      claimPersonalSeed: vi.fn(),
      createReport,
    } as unknown as ReportsRepository;

    const seeder1 = new ReportsPersonalSeederService(repoAlreadySeeded, txRunner);
    expect(await seeder1.ensurePersonalDefaultReports(USER_ID)).toBe(false);
    expect(repoAlreadySeeded.claimPersonalSeed).not.toHaveBeenCalled();
    expect(createReport).not.toHaveBeenCalled();

    // Гонка двух вкладок: hasPersonalSeed=false, но ON CONFLICT DO NOTHING вернул false.
    const repoRace = {
      hasPersonalSeed: vi.fn(async () => false),
      claimPersonalSeed: vi.fn(async () => false),
      createReport,
    } as unknown as ReportsRepository;
    const seeder2 = new ReportsPersonalSeederService(repoRace, txRunner);
    expect(await seeder2.ensurePersonalDefaultReports(USER_ID)).toBe(false);
    expect(createReport).not.toHaveBeenCalled();
  });

  it('пропускает автопосев при достижении квоты 200 личных отчётов и не фиксирует метку (#1843)', async () => {
    const createReport = vi.fn();
    const claimPersonalSeed = vi.fn();
    const repo = {
      hasPersonalSeed: vi.fn(async () => false),
      countPersonalByOwnerLocked: vi.fn(async () => 200),
      claimPersonalSeed,
      createReport,
    } as unknown as ReportsRepository;

    const seeder = new ReportsPersonalSeederService(repo, txRunner);
    expect(await seeder.ensurePersonalDefaultReports(USER_ID)).toBe(false);
    expect(claimPersonalSeed).not.toHaveBeenCalled();
    expect(createReport).not.toHaveBeenCalled();
  });

  it('при наличии системного шаблона берёт lockReport и клонирует привязки медиа report_files (#1843)', async () => {
    const fileId = '00000000-0000-4000-8000-000000009999';
    const findMany = vi.fn(async () => [{ fileId }]);
    const createMany = vi.fn(async () => ({ count: 1 }));
    const txWithMedia = {
      run: vi.fn(async <T>(fn: (tx: TransactionClient) => Promise<T>) =>
        fn({ reportFile: { findMany, createMany } } as unknown as TransactionClient),
      ),
    } as unknown as TransactionRunner;
    const lockReport = vi.fn(async () => ({ id: 'tpl-1' }));
    const baseDoc = defaultPersonalLaborReportDocument();
    const docWithMedia = {
      ...baseDoc,
      pages: [
        {
          ...baseDoc.pages[0]!,
          widgets: [
            ...baseDoc.pages[0]!.widgets,
            {
              id: 'w-img',
              kind: 'media' as const,
              title: 'Баннер',
              layout: { x: 0, y: 20, w: 4, h: 3 },
              displayMode: 'single' as const,
              fit: 'cover' as const,
              autoPlaySeconds: 0,
              items: [{ id: 'm-1', source: 'file' as const, fileId }],
            },
          ],
        },
      ],
    };
    const repo = {
      hasPersonalSeed: vi.fn(async () => false),
      countPersonalByOwnerLocked: vi.fn(async () => 0),
      claimPersonalSeed: vi.fn(async () => true),
      findReportBySystemCode: vi.fn(async () => ({ id: 'tpl-1' })),
      lockReport,
      findReportById: vi.fn(async () => ({
        id: 'tpl-1',
        title: 'Мои трудозатраты (ред.)',
        description: 'Обновлённое описание',
        icon: 'clock',
      })),
      findDashboard: vi.fn(async () => ({ document: docWithMedia })),
      createReport: vi.fn(async () => ({ id: 'rep-cloned-1' })),
      upsertDashboard: vi.fn(async () => ({ id: 'dash-1', revision: 1 })),
    } as unknown as ReportsRepository;

    const seeder = new ReportsPersonalSeederService(repo, txWithMedia);
    expect(await seeder.ensurePersonalDefaultReports(USER_ID)).toBe(true);
    expect(lockReport).toHaveBeenCalledWith(expect.anything(), 'tpl-1');
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ ownerScope: 'report', ownerId: 'tpl-1' }),
      }),
    );
    expect(createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [
          expect.objectContaining({
            ownerScope: 'report',
            ownerId: 'rep-cloned-1',
            fileId,
            uploadedById: USER_ID,
          }),
        ],
        skipDuplicates: true,
      }),
    );
  });
});
