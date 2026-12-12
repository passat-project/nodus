import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, Permission, type AuthUser } from '@nodus/contracts';

import type { SignedUrlService } from '../../core/crypto/signed-url.service.js';
import type { TransactionRunner } from '../../core/database/transaction-runner.js';
import type { EventBus } from '../../core/events/event-bus.js';
import { ReportsAccessService } from './reports-access.service.js';
import { ReportsMediaService } from './reports-media.service.js';
import { ReportsQueryService } from './reports-query.service.js';
import { ReportsService } from './reports.service.js';
import type { ReportRecord, ReportsRepository } from './reports.repository.js';

const OWNER: AuthUser = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'owner@nodus.local',
  displayName: 'Владелец',
  permissions: [Permission.REPORTS_MANAGE_SHARED],
};

const PEER: AuthUser = {
  id: '22222222-2222-4222-8222-222222222222',
  email: 'peer@nodus.local',
  displayName: 'Сотрудник',
  permissions: [],
};

const REPORT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const FILE_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function makeReport(overrides: Partial<ReportRecord> = {}): ReportRecord {
  return {
    id: REPORT_ID,
    section: 'shared',
    scopeKind: 'company',
    projectId: null,
    portfolioId: null,
    folderId: null,
    ownerId: OWNER.id,
    title: 'Сводка компании',
    description: 'Описание',
    icon: 'chart',
    isSystem: false,
    systemCode: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    shares: [],
    ...overrides,
  };
}

describe('ReportsService: create, saveDocument (200/409), getShares, setFavorite (#1466)', () => {
  const roles = {
    effectiveRoleIds: vi.fn().mockResolvedValue([]),
    roleRefs: vi.fn().mockResolvedValue([{ id: 'r-1', code: 'gip', name: 'ГИП' }]),
    memberIdsOfRoles: vi.fn().mockResolvedValue([]),
  };
  const org = {
    departmentAncestorIds: vi.fn().mockResolvedValue([]),
    departmentRefs: vi.fn().mockResolvedValue([{ id: 'd-1', name: 'Отдел АР', isActive: true }]),
  };
  const profiles = {
    findRefs: vi
      .fn()
      .mockResolvedValue([{ id: PEER.id, displayName: 'Сотрудник', avatarUrl: null }]),
    findIdsByDepartment: vi.fn().mockResolvedValue([]),
    findIdsByDepartments: vi.fn().mockResolvedValue([]),
    listActiveIds: vi.fn().mockResolvedValue([OWNER.id]),
  };
  const signedUrls = {
    fileContentUrl: vi.fn((id: string) => `/api/v1/files/${id}/content?exp=1&sig=ok`),
  } as unknown as SignedUrlService;

  it('создаёт отчёт, сохраняет полотно (200 и 409), гидратирует shares и подписывает mediaUrls', async () => {
    const rep = makeReport({
      shares: [
        {
          id: 's1',
          reportId: REPORT_ID,
          subjectKind: 'all',
          subjectId: null,
          level: 'view',
          createdAt: new Date(),
        },
        {
          id: 's2',
          reportId: REPORT_ID,
          subjectKind: 'user',
          subjectId: PEER.id,
          level: 'edit',
          createdAt: new Date(),
        },
        {
          id: 's3',
          reportId: REPORT_ID,
          subjectKind: 'department',
          subjectId: 'd-1',
          level: 'view',
          createdAt: new Date(),
        },
        {
          id: 's4',
          reportId: REPORT_ID,
          subjectKind: 'role',
          subjectId: 'r-1',
          level: 'view',
          createdAt: new Date(),
        },
      ],
    });
    const docWithFile = {
      schemaVersion: 2 as const,
      layoutSettings: { widthMode: 'standard' as const },
      defaults: { period: '30d' as const },
      globalFilters: [],
      pages: [
        {
          id: 'main',
          title: 'Основная',
          widgets: [
            {
              id: 'w1',
              kind: 'media' as const,
              title: 'Фото',
              displayMode: 'single' as const,
              fit: 'cover' as const,
              autoPlaySeconds: 0,
              items: [
                { id: 'i1', source: 'file' as const, fileId: FILE_ID, cacheBustDaily: false },
              ],
              layout: { x: 0, y: 0, w: 6, h: 4 },
            },
          ],
        },
      ],
    };
    const repo = {
      findReportById: vi.fn().mockResolvedValue(rep),
      findFolderById: vi.fn().mockResolvedValue({ id: 'fld-1', section: 'shared', ownerId: null }),
      createReport: vi.fn().mockResolvedValue(rep),
      upsertDashboard: vi.fn().mockResolvedValue({ revision: 2, document: docWithFile }),
      replaceShares: vi.fn().mockResolvedValue(rep.shares),
      lockReport: vi.fn().mockResolvedValue({ id: REPORT_ID }),
      lockDashboard: vi
        .fn()
        .mockResolvedValueOnce({ id: 'd-1', revision: 1 })
        .mockResolvedValueOnce({ id: 'd-1', revision: 5 }),
      updateReport: vi.fn().mockResolvedValue(rep),
      favoriteReportIds: vi.fn().mockResolvedValue(new Set()),
      findBoundMediaFileIds: vi.fn().mockResolvedValue([FILE_ID]),
      setFavorite: vi.fn().mockResolvedValue(undefined),
    } as unknown as ReportsRepository;
    const access = new ReportsAccessService(roles as never, org as never);
    const tx = {
      reportFile: {
        findMany: vi.fn().mockResolvedValue([]),
        deleteMany: vi.fn(),
        createMany: vi.fn(),
      },
    };
    const txRunner = {
      run: vi.fn((fn: (t: unknown) => unknown) => fn(tx)),
    } as unknown as TransactionRunner;
    const eventBus = { emit: vi.fn().mockResolvedValue(undefined) } as unknown as EventBus;
    const media = new ReportsMediaService(
      repo,
      access,
      txRunner,
      profiles as never,
      org as never,
      roles as never,
      signedUrls,
    );
    const queries = new ReportsQueryService(
      repo,
      access,
      {} as never,
      media,
      {} as never,
      {} as never,
    );
    const service = new ReportsService(repo, access, media, queries, txRunner, eventBus);

    const created = await service.create(
      {
        section: 'shared',
        scopeKind: 'company',
        title: 'Новый',
        icon: 'chart',
        visibleToAll: true,
        folderId: 'fld-1',
      },
      OWNER,
    );
    expect(created.mediaUrls?.[FILE_ID]).toContain('sig=ok');

    const saved = await service.saveDocument(
      REPORT_ID,
      { expectedRevision: 1, document: docWithFile },
      OWNER,
    );
    expect(saved.revision).toBe(2);

    await expect(
      service.saveDocument(REPORT_ID, { expectedRevision: 1, document: docWithFile }, OWNER),
    ).rejects.toMatchObject({ code: ErrorCode.REPORT_REVISION_CONFLICT, httpStatus: 409 });

    const shares = await service.getShares(REPORT_ID, OWNER);
    expect(shares.rules.map((r) => r.subjectLabel)).toEqual([
      'Вся компания',
      'Сотрудник',
      'Отдел АР',
      'ГИП',
    ]);

    await service.setFavorite(REPORT_ID, true, OWNER);
    expect(repo.setFavorite).toHaveBeenCalledWith(OWNER.id, REPORT_ID, true);
  });
});
