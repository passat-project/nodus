import { describe, expect, it, vi } from 'vitest';
import { PERSONAL_LABOR_TEMPLATE_CODE } from '@nodus/contracts';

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
});
