import { describe, expect, it, vi } from 'vitest';

import type { FeatureFlagService } from '../../core/feature-flags/feature-flag.service.js';
import type { RoleMembershipReader } from '../../core/ports/role-membership.port.js';
import type { ReportsAccessService } from './reports-access.service.js';
import { ReportsFileAccessContributor } from './reports-file-access.provider.js';
import type { ReportsRepository } from './reports.repository.js';

/** Тесты контрибьютора доступа к медиа-файлам отчётов (#1466, C10, I10). */
describe('ReportsFileAccessContributor (#1466)', () => {
  it('возвращает deny: true при выключенном флаге reports (I10)', async () => {
    const repo = {
      findReportFileBindings: vi.fn(async () => [{ ownerId: 'rep-1' }]),
    } as unknown as ReportsRepository;
    const access = {} as ReportsAccessService;
    const featureFlags = { isEnabled: vi.fn(async () => false) } as unknown as FeatureFlagService;
    const roles = {} as RoleMembershipReader;

    const contributor = new ReportsFileAccessContributor(repo, access, featureFlags, roles);
    expect(await contributor.check('file-1', 'u-1')).toEqual({
      canView: false,
      canEdit: false,
      deny: true,
    });
  });

  it('ReportsFileAccessContributor возвращает deny: true чужому пользователю поверх owner_id', async () => {
    const repo = {
      findReportFileBindings: vi.fn(async () => [{ ownerId: 'rep-1' }]),
      findReportsByIds: vi.fn(async () => [
        {
          id: 'rep-1',
          section: 'personal',
          ownerId: 'u-owner',
          shares: [],
        },
      ]),
    } as unknown as ReportsRepository;
    const access = {
      resolveSubjects: vi.fn(async () => ({
        userId: 'u-other',
        permissions: [],
        roleIds: new Set(),
        departmentIds: new Set(),
      })),
      preloadProjectAccess: vi.fn(async () => new Map()),
      resolveAccess: vi.fn(async () => ({
        canView: false,
        canEdit: false,
        canShare: false,
        canDelete: false,
      })),
    } as unknown as ReportsAccessService;
    const featureFlags = { isEnabled: vi.fn(async () => true) } as unknown as FeatureFlagService;
    const roles = {
      effectivePermissions: vi.fn(async () => []),
    } as unknown as RoleMembershipReader;

    const contributor = new ReportsFileAccessContributor(repo, access, featureFlags, roles);
    expect(await contributor.check('file-1', 'u-other')).toEqual({
      canView: false,
      canEdit: false,
      deny: true,
    });
  });

  it('ReportsFileAccessContributor разрешает просмотр, если хотя бы один привязанный отчёт виден', async () => {
    const repo = {
      findReportFileBindings: vi.fn(async () => [
        { ownerId: 'rep-secret' },
        { ownerId: 'rep-open' },
      ]),
      findReportsByIds: vi.fn(async () => [{ id: 'rep-secret' }, { id: 'rep-open' }]),
    } as unknown as ReportsRepository;
    const access = {
      resolveSubjects: vi.fn(async () => ({
        userId: 'u-1',
        permissions: [],
        roleIds: new Set(),
        departmentIds: new Set(),
      })),
      preloadProjectAccess: vi.fn(async () => new Map()),
      resolveAccess: vi
        .fn()
        .mockResolvedValueOnce({
          canView: false,
          canEdit: false,
          canShare: false,
          canDelete: false,
        })
        .mockResolvedValueOnce({
          canView: true,
          canEdit: false,
          canShare: false,
          canDelete: false,
        }),
    } as unknown as ReportsAccessService;
    const featureFlags = { isEnabled: vi.fn(async () => true) } as unknown as FeatureFlagService;
    const roles = {
      effectivePermissions: vi.fn(async () => []),
    } as unknown as RoleMembershipReader;

    const contributor = new ReportsFileAccessContributor(repo, access, featureFlags, roles);
    expect(await contributor.check('file-shared', 'u-1')).toEqual({
      canView: true,
      canEdit: false,
      immutable: true,
    });
  });
});
