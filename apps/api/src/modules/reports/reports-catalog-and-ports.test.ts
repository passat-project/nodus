import { describe, expect, it, vi } from 'vitest';
import { Permission, SYSTEM_REPORT_TEMPLATES, type AuthUser } from '@nodus/contracts';

import type { TransactionRunner } from '../../core/database/transaction-runner.js';
import type { FeatureFlagService } from '../../core/feature-flags/feature-flag.service.js';
import { ReportsAccessService } from './reports-access.service.js';
import { ReportsCatalogSeeder } from './reports-catalog.seeder.js';
import { ReportReaderProvider } from './reports-ports.module.js';
import type { ReportRecord, ReportsRepository } from './reports.repository.js';

const USER_OWNER: AuthUser = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'owner@nodus.local',
  displayName: 'Автор',
  permissions: [Permission.REPORTS_MANAGE_SHARED],
};

function makeReport(overrides: Partial<ReportRecord> = {}): ReportRecord {
  return {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    section: 'shared',
    scopeKind: 'company',
    projectId: null,
    portfolioId: null,
    folderId: null,
    ownerId: USER_OWNER.id,
    title: 'Отчёт',
    description: '',
    icon: 'chart',
    isSystem: false,
    systemCode: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    shares: [],
    ...overrides,
  };
}

describe('ReportsCatalogSeeder и ReportReaderProvider (#1466)', () => {
  const roles = { effectiveRoleIds: vi.fn().mockResolvedValue([]) };
  const org = { departmentAncestorIds: vi.fn().mockResolvedValue([]) };

  it('ReportReaderProvider.existsProjectReport требует флаг `reports` и только шаблоны `templates + project`', async () => {
    const repo = {
      findReportById: vi
        .fn()
        .mockResolvedValueOnce(makeReport({ section: 'templates', scopeKind: 'project' }))
        .mockResolvedValueOnce(makeReport({ section: 'personal', scopeKind: 'project' })),
      listReports: vi.fn().mockResolvedValue([]),
    } as unknown as ReportsRepository;
    const access = new ReportsAccessService(roles as never, org as never);
    const flags = { isEnabled: vi.fn().mockResolvedValue(true) } as unknown as FeatureFlagService;
    const provider = new ReportReaderProvider(repo, access, flags);

    expect(await provider.existsProjectReport('rep-tpl')).toBe(true);
    expect(await provider.existsProjectReport('rep-personal')).toBe(false);

    (flags.isEnabled as ReturnType<typeof vi.fn>).mockResolvedValue(false);
    expect(await provider.existsProjectReport('rep-tpl')).toBe(false);
    expect(await provider.filterVisibleReportIds(['rep-tpl'], USER_OWNER)).toEqual(new Set());
  });

  it('ReportsCatalogSeeder идемпотентно сеет все системные шаблоны один раз', async () => {
    const existingCodes = new Set<string>();
    const repo = {
      findReportBySystemCode: vi.fn(async (code: string) =>
        existingCodes.has(code) ? { id: `id-${code}` } : null,
      ),
      createReport: vi.fn(async (data: { systemCode: string }) => {
        existingCodes.add(data.systemCode);
        return { id: `id-${data.systemCode}` };
      }),
      upsertDashboard: vi.fn().mockResolvedValue({ revision: 1 }),
      replaceShares: vi.fn().mockResolvedValue([]),
    } as unknown as ReportsRepository;
    const txRunner = {
      run: vi.fn((fn: (t: unknown) => unknown) => fn({})),
    } as unknown as TransactionRunner;
    const seeder = new ReportsCatalogSeeder(repo, txRunner);

    expect(await seeder.seedMissing()).toBe(SYSTEM_REPORT_TEMPLATES.length);
    expect(await seeder.seedMissing()).toBe(0);
  });
});
