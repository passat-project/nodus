import { Readable } from 'node:stream';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import {
  ErrorCode,
  Permission,
  defaultHomeDashboardDocument,
  type AuthUser,
} from '@nodus/contracts';

import type { SignedUrlService } from '../../core/crypto/signed-url.service.js';
import type { TransactionRunner } from '../../core/database/transaction-runner.js';
import type { EventBus } from '../../core/events/event-bus.js';
import type { FileStorage } from '../../core/ports/file-storage.port.js';
import type { ProjectTypeTabCleaner } from '../../core/ports/project-type-tab-cleaner.port.js';
import { ReportsAccessService } from './reports-access.service.js';
import { ReportsMediaService } from './reports-media.service.js';
import { ReportsQueryService } from './reports-query.service.js';
import { ReportsService } from './reports.service.js';
import type { ReportRecord, ReportsRepository } from './reports.repository.js';

const USER_OWNER: AuthUser = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'owner@nodus.local',
  displayName: 'Автор',
  permissions: [Permission.REPORTS_MANAGE_SHARED],
};

const USER_OTHER_SHARED: AuthUser = {
  id: '22222222-2222-4222-8222-222222222222',
  email: 'colleague@nodus.local',
  displayName: 'Коллега',
  permissions: [Permission.REPORTS_MANAGE_SHARED],
};

const USER_ADMIN: AuthUser = {
  id: '33333333-3333-4333-8333-333333333333',
  email: 'admin@nodus.local',
  displayName: 'Админ',
  permissions: [Permission.REPORTS_MANAGE_ALL],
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
    title: 'Общий отчёт',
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

describe('ReportsModule: security, media и адресный realtime (#1466)', () => {
  const roles = {
    effectiveRoleIds: vi.fn().mockResolvedValue([]),
    roleRefs: vi.fn().mockResolvedValue([]),
    memberIdsOfRoles: vi.fn().mockResolvedValue([]),
  };
  const org = {
    departmentAncestorIds: vi.fn().mockResolvedValue([]),
    departmentRefs: vi.fn().mockResolvedValue([]),
  };
  const profiles = {
    findRefs: vi.fn().mockResolvedValue([]),
    findIdsByDepartment: vi.fn().mockResolvedValue(['44444444-4444-4444-8444-444444444444']),
    findIdsByDepartments: vi.fn().mockResolvedValue(['44444444-4444-4444-8444-444444444444']),
    listActiveIds: vi.fn().mockResolvedValue([USER_OWNER.id, USER_OTHER_SHARED.id]),
  };

  it('reports.manage_shared НЕ даёт редактировать/шарить/удалять чужой общий отчёт', async () => {
    const access = new ReportsAccessService(roles as never, org as never);
    const sharedByOwner = makeReport({
      section: 'shared',
      ownerId: USER_OWNER.id,
      shares: [
        {
          id: 's1',
          reportId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          subjectKind: 'all',
          subjectId: null,
          level: 'view',
          createdAt: new Date(),
        },
      ],
    });

    const colleagueAccess = await access.resolveAccess(
      sharedByOwner,
      await access.resolveSubjects(USER_OTHER_SHARED),
    );
    expect(colleagueAccess).toEqual({
      canView: true,
      canEdit: false,
      canShare: false,
      canDelete: false,
    });

    const adminAccess = await access.resolveAccess(
      sharedByOwner,
      await access.resolveSubjects(USER_ADMIN),
    );
    expect(adminAccess).toEqual({ canView: true, canEdit: true, canShare: true, canDelete: true });
  });

  it('ReportsMediaService: copyFromHome, uploadMedia (lockReport + sharp) и адресная audience для personal', async () => {
    const locked = vi.fn().mockResolvedValue({ id: 'rep-1' });
    const repo = {
      findReportById: vi
        .fn()
        .mockResolvedValue(makeReport({ id: 'rep-1', ownerId: USER_OWNER.id })),
      findDashboard: vi.fn().mockResolvedValue(null),
      findBoundMediaFileIds: vi.fn().mockResolvedValue(['f-1']),
      lockReport: locked,
    } as unknown as ReportsRepository;
    const access = new ReportsAccessService(roles as never, org as never);
    const tx = {
      reportFile: { count: vi.fn().mockResolvedValue(0), create: vi.fn().mockResolvedValue({}) },
    };
    const txRunner = {
      run: vi.fn((fn: (t: unknown) => unknown) => fn(tx)),
    } as unknown as TransactionRunner;
    const storage = {
      save: vi.fn().mockResolvedValue({ fileId: 'f-1' }),
      remove: vi.fn().mockResolvedValue(undefined),
    } as unknown as FileStorage;
    const signedUrls = {
      fileContentUrl: vi.fn((id: string) => `/api/v1/files/${id}/content?exp=9&sig=x`),
    } as unknown as SignedUrlService;
    const media = new ReportsMediaService(
      repo,
      access,
      txRunner,
      profiles as never,
      org as never,
      roles as never,
      signedUrls,
      storage,
    );

    const cloneSrc = await media.resolveCloneSource(
      undefined,
      true,
      await access.resolveSubjects(USER_OWNER),
    );
    expect(cloneSrc).toEqual({ scope: 'home', ownerId: 'default' });
    const initDoc = await media.loadDocumentForClone(cloneSrc!, tx as never);
    expect(initDoc.pages[0]?.widgets.length).toBe(
      defaultHomeDashboardDocument().pages[0]?.widgets.length,
    );

    const png = await sharp({
      create: { width: 2, height: 2, channels: 4, background: { r: 1, g: 2, b: 3, alpha: 1 } },
    })
      .png()
      .toBuffer();
    const uploaded = await media.uploadMedia(
      'rep-1',
      USER_OWNER,
      { name: 'img.png', mime: 'image/png', size: png.length },
      Readable.from(png),
    );
    expect(uploaded.fileId).toBe('f-1');
    expect(locked).toHaveBeenCalledWith(tx, 'rep-1');

    const personal = makeReport({
      section: 'personal',
      ownerId: USER_OWNER.id,
      shares: [
        {
          id: 's-dept',
          reportId: 'rep-1',
          subjectKind: 'department',
          subjectId: 'dept-1',
          level: 'view',
          createdAt: new Date(),
        },
      ],
    });
    const routing = await media.buildRealtimeRouting(personal, USER_OWNER.id);
    expect(routing.realtimeBroadcast).toBeUndefined();
    expect(routing.audience).toContain('44444444-4444-4444-8444-444444444444');
  });

  it('ReportsService: запрет смены папки на чужом personal, без broadcast в updateShares и передача actorId в tabCleaner', async () => {
    const personal = makeReport({
      id: 'rep-p',
      section: 'personal',
      ownerId: USER_OWNER.id,
      shares: [
        {
          id: 's-edit',
          reportId: 'rep-p',
          subjectKind: 'user',
          subjectId: USER_OTHER_SHARED.id,
          level: 'edit',
          createdAt: new Date(),
        },
      ],
    });
    const repo = {
      findReportById: vi.fn().mockResolvedValue(personal),
      lockReport: vi.fn().mockResolvedValue({ id: 'rep-p' }),
      replaceShares: vi.fn().mockResolvedValue([]),
      deleteReport: vi.fn().mockResolvedValue(undefined),
      favoriteReportIds: vi.fn().mockResolvedValue(new Set()),
    } as unknown as ReportsRepository;
    const access = new ReportsAccessService(roles as never, org as never);
    const tx = { reportFile: { findMany: vi.fn().mockResolvedValue([]), deleteMany: vi.fn() } };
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
    );
    const queries = new ReportsQueryService(
      repo,
      access,
      {} as never,
      media,
      {} as never,
      {} as never,
    );
    const tabCleaner: ProjectTypeTabCleaner = {
      findTypesUsingReport: vi.fn().mockResolvedValue([]),
      removeReportFromProjectTypes: vi.fn().mockResolvedValue(['pt-1']),
    };
    const service = new ReportsService(
      repo,
      access,
      media,
      queries,
      txRunner,
      eventBus,
      undefined,
      tabCleaner,
    );

    await expect(
      service.updateMeta(
        'rep-p',
        { folderId: '55555555-5555-4555-8555-555555555555' },
        USER_OTHER_SHARED,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.REPORT_FORBIDDEN, httpStatus: 403 });

    await service.updateShares('rep-p', { rules: [] }, USER_OWNER);
    expect((eventBus.emit as ReturnType<typeof vi.fn>).mock.calls[0]?.[2]).not.toHaveProperty(
      'realtimeBroadcast',
    );

    await service.delete('rep-p', USER_OWNER);
    expect(tabCleaner.removeReportFromProjectTypes).toHaveBeenCalledWith(
      'rep-p',
      tx,
      USER_OWNER.id,
    );
  });
});
