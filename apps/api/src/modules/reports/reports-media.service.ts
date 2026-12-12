import type { Readable } from 'node:stream';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ErrorCode,
  dashboardDocumentSchema,
  defaultHomeDashboardDocument,
  normalizeDashboardDocument,
  type AuthUser,
  type DashboardDocumentV2,
  type ReportDetail,
  type ReportMediaUploadResponse,
  type ReportShareRule,
  type ReportSummary,
} from '@nodus/contracts';

import { SignedUrlService } from '../../core/crypto/signed-url.service.js';
import {
  DASHBOARD_MEDIA_MAX_FILES_PER_DOC,
  extractDashboardMediaFileIds,
  sanitizeDashboardImage,
} from '../../core/dashboard/dashboard-media.helper.js';
import { TransactionRunner } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { FILE_STORAGE, type FileStorage } from '../../core/ports/file-storage.port.js';
import {
  ORG_STRUCTURE_READER,
  type OrgStructureReader,
} from '../../core/ports/org-structure.port.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../core/ports/role-membership.port.js';
import { USER_PROFILE_READER, type UserProfileReader } from '../../core/ports/user-profile.port.js';
import { ReportsAccessService, type ReportEffectiveAccess } from './reports-access.service.js';
import {
  ReportsRepository,
  type ReportRecord,
  type ReportShareRecord,
} from './reports.repository.js';

/** Результат маршрутизации realtime-события отчёта в `apps/gateway`. */
export interface ReportRealtimeRouting {
  readonly realtimeBroadcast?: true;
  readonly audience?: string[];
}

/**
 * Вспомогательный сервис модуля «Отчёты» (#1466):
 * - загрузка изображений (`POST /reports/:id/media`) с `sharp`-санитайзом (без EXIF) и `lockReport`;
 * - гидратация подписей правил доступа (`subjectLabel`);
 * - маппинг DTO (`ReportSummary` / `ReportDetail` + подписанные `mediaUrls`) и адресная realtime-аудитория.
 */
@Injectable()
export class ReportsMediaService {
  constructor(
    private readonly repo: ReportsRepository,
    private readonly access: ReportsAccessService,
    private readonly txRunner: TransactionRunner,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    @Inject(ORG_STRUCTURE_READER) private readonly org: OrgStructureReader,
    @Inject(ROLE_MEMBERSHIP_READER) private readonly roles: RoleMembershipReader,
    @Optional() private readonly signedUrls?: SignedUrlService,
    @Optional() @Inject(FILE_STORAGE) private readonly storage?: FileStorage,
  ) {}

  /** Загружает изображение (валидация формата + срез EXIF через `sharp`) и привязывает под `lockReport`. */
  async uploadMedia(
    reportId: string,
    actor: AuthUser,
    input: { name: string; mime: string; size: number },
    content: Readable,
  ): Promise<ReportMediaUploadResponse> {
    if (!this.storage || !this.signedUrls) {
      throw new DomainException(ErrorCode.INTERNAL_ERROR, 'File storage is not configured');
    }
    const report = await this.repo.findReportById(reportId);
    if (!report) {
      throw new DomainException(ErrorCode.REPORT_NOT_FOUND, 'Отчёт не найден', undefined, 404);
    }
    const subjects = await this.access.resolveSubjects(actor);
    this.access.assertCanEdit(await this.access.resolveAccess(report, subjects));

    const clean = await sanitizeDashboardImage(content, input);
    const saved = await this.storage.save(
      { ownerId: actor.id, name: input.name, mime: clean.mime, size: clean.size },
      clean.stream,
    );
    try {
      await this.txRunner.run(async (tx) => {
        const locked = await this.repo.lockReport(tx, reportId);
        if (!locked) {
          throw new DomainException(ErrorCode.REPORT_NOT_FOUND, 'Отчёт не найден', undefined, 404);
        }
        const count = await tx.reportFile.count({
          where: { ownerScope: 'report', ownerId: reportId },
        });
        if (count >= DASHBOARD_MEDIA_MAX_FILES_PER_DOC) {
          throw new DomainException(
            ErrorCode.REPORT_MEDIA_LIMIT,
            'Превышен лимит изображений в одном отчёте',
          );
        }
        await tx.reportFile.create({
          data: {
            ownerScope: 'report',
            ownerId: reportId,
            fileId: saved.fileId,
            uploadedById: actor.id,
          },
        });
      });
      return {
        fileId: saved.fileId,
        url: this.signedUrls.fileContentUrl(saved.fileId),
        name: input.name,
        mime: clean.mime,
        size: clean.size,
      };
    } catch (error) {
      await this.storage.remove([saved.fileId]).catch(() => undefined);
      throw error;
    }
  }

  /** Дополняет правила `report_shares` человекочитаемыми подписями `subjectLabel`. */
  async hydrateShares(shares: readonly ReportShareRecord[]): Promise<ReportShareRule[]> {
    const idsOf = (kind: string) =>
      shares.filter((s) => s.subjectKind === kind && s.subjectId).map((s) => s.subjectId!);
    const [userIds, deptIds, roleIds] = [idsOf('user'), idsOf('department'), idsOf('role')];
    const [users, depts, roleList] = await Promise.all([
      userIds.length > 0 ? this.profiles.findRefs(userIds) : Promise.resolve([]),
      deptIds.length > 0 ? this.org.departmentRefs(deptIds) : Promise.resolve([]),
      roleIds.length > 0 && this.roles.roleRefs
        ? this.roles.roleRefs(roleIds)
        : Promise.resolve([]),
    ]);
    const userMap = new Map(users.map((u) => [u.id, u.displayName]));
    const deptMap = new Map(depts.map((d) => [d.id, d.name]));
    const roleMap = new Map(roleList.map((r) => [r.id, r.name]));

    return shares.map((s) => {
      const subjectLabel =
        s.subjectKind === 'all'
          ? 'Вся компания'
          : s.subjectKind === 'user' && s.subjectId
            ? userMap.get(s.subjectId)
            : s.subjectKind === 'department' && s.subjectId
              ? deptMap.get(s.subjectId)
              : s.subjectKind === 'role' && s.subjectId
                ? roleMap.get(s.subjectId)
                : undefined;
      return {
        subjectKind: s.subjectKind as ReportShareRule['subjectKind'],
        subjectId: s.subjectId,
        level: s.level as ReportShareRule['level'],
        ...(subjectLabel ? { subjectLabel } : {}),
      };
    });
  }

  /**
   * Вычисляет маршрутизацию realtime-события для отчёта (I8/I9):
   * - `templates` и `shared` с `all`/ролью/отделом → `realtimeBroadcast: true`;
   * - `personal` НИКОГДА не уходит в broadcast: собирает точную адресную `audience`
   *   (владелец + прямые user-shares + сотрудники расшаренных отделов + активные при `all`).
   */
  async buildRealtimeRouting(
    report: ReportRecord,
    actorId: string,
    extraUserIds: readonly string[] = [],
  ): Promise<ReportRealtimeRouting> {
    if (report.section === 'templates') {
      return { realtimeBroadcast: true };
    }
    const hasAll = report.shares.some((s) => s.subjectKind === 'all');
    const hasGroupShare = report.shares.some(
      (s) => s.subjectKind === 'role' || s.subjectKind === 'department',
    );
    if (report.section === 'shared' && (hasAll || hasGroupShare)) {
      return { realtimeBroadcast: true };
    }
    const audience = new Set<string>([actorId, ...extraUserIds]);
    if (report.ownerId) audience.add(report.ownerId);
    for (const share of report.shares) {
      if (share.subjectKind === 'user' && share.subjectId) {
        audience.add(share.subjectId);
      } else if (
        share.subjectKind === 'department' &&
        share.subjectId &&
        this.profiles.findIdsByDepartment
      ) {
        const members = await this.profiles.findIdsByDepartment(share.subjectId);
        for (const uid of members) audience.add(uid);
      } else if (share.subjectKind === 'all' && this.profiles.listActiveIds) {
        const allActive = await this.profiles.listActiveIds();
        for (const uid of allActive) audience.add(uid);
      }
    }
    return { audience: [...audience] };
  }

  /** Преобразует запись БД в краткий DTO `ReportSummary`. */
  toSummary(
    report: ReportRecord,
    access: ReportEffectiveAccess,
    isFavorite: boolean,
    actorId: string,
  ): ReportSummary {
    return {
      id: report.id,
      section: report.section as ReportSummary['section'],
      scopeKind: report.scopeKind as ReportSummary['scopeKind'],
      projectId: report.projectId,
      portfolioId: report.portfolioId,
      folderId: report.folderId,
      ownerId: report.ownerId,
      title: report.title,
      description: report.description || null,
      icon: report.icon as ReportSummary['icon'],
      isSystem: report.isSystem,
      isFavorite,
      sharedWithMe: report.section === 'personal' && report.ownerId !== actorId,
      canEdit: access.canEdit,
      canShare: access.canShare,
      canDelete: access.canDelete,
      updatedAt: report.updatedAt.toISOString(),
    };
  }

  /** Преобразует запись БД + документ `dashboards` в `ReportDetail` с подписанными `mediaUrls`. */
  async toDetail(
    report: ReportRecord,
    dashboard: { revision: number; document: unknown } | null,
    access: ReportEffectiveAccess,
    isFavorite: boolean,
    actorId: string,
  ): Promise<ReportDetail> {
    const parsed = dashboard ? dashboardDocumentSchema.safeParse(dashboard.document) : null;
    const document: DashboardDocumentV2 =
      parsed && parsed.success
        ? normalizeDashboardDocument(parsed.data)
        : createEmptyReportDocument();
    const mediaUrls = await this.resolveMediaUrls(report.id, document);
    return {
      ...this.toSummary(report, access, isFavorite, actorId),
      revision: dashboard?.revision ?? 0,
      document,
      ...(mediaUrls ? { mediaUrls } : {}),
    };
  }

  /** Подписывает только `fileId`, реально привязанные к отчёту в `report_files` (без IDOR). */
  private async resolveMediaUrls(
    reportId: string,
    document: DashboardDocumentV2,
  ): Promise<Record<string, string> | undefined> {
    if (!this.signedUrls || !this.repo.findBoundMediaFileIds) return undefined;
    const ids = [...extractDashboardMediaFileIds(document)];
    if (ids.length === 0) return undefined;
    const bound = await this.repo.findBoundMediaFileIds('report', reportId, ids);
    if (bound.length === 0) return undefined;
    const out: Record<string, string> = {};
    for (const fileId of bound) out[fileId] = this.signedUrls.fileContentUrl(fileId);
    return out;
  }

  /** Подготавливает стартовый документ v2 и источник медиа-файлов при создании отчёта. */
  async resolveInitialDocument(
    sourceReportId: string | undefined,
    copyFromHome: boolean | undefined,
    subjects: Awaited<ReturnType<ReportsAccessService['resolveSubjects']>>,
  ): Promise<{
    document: DashboardDocumentV2;
    cloneSource: { scope: 'home' | 'report'; ownerId: string } | null;
  }> {
    let document: DashboardDocumentV2 = createEmptyReportDocument();
    let cloneSource: { scope: 'home' | 'report'; ownerId: string } | null = null;
    if (sourceReportId) {
      const source = await this.repo.findReportById(sourceReportId);
      if (!source) {
        throw new DomainException(
          ErrorCode.REPORT_NOT_FOUND,
          'Исходный отчёт не найден',
          undefined,
          404,
        );
      }
      this.access.assertCanView(await this.access.resolveAccess(source, subjects));
      const srcDash = await this.repo.findDashboard('report', source.id);
      const parsed = srcDash ? dashboardDocumentSchema.safeParse(srcDash.document) : null;
      if (parsed && parsed.success) document = normalizeDashboardDocument(parsed.data);
      cloneSource = { scope: 'report', ownerId: source.id };
    } else if (copyFromHome) {
      const homeDash = await this.repo.findDashboard('home', 'default');
      const parsed = homeDash ? dashboardDocumentSchema.safeParse(homeDash.document) : null;
      // Если Главная ещё ни разу не сохранялась в БД — копируем дефолтный системный пресет Главной.
      document =
        parsed && parsed.success
          ? normalizeDashboardDocument(parsed.data)
          : defaultHomeDashboardDocument();
      cloneSource = { scope: 'home', ownerId: 'default' };
    }
    return { document, cloneSource };
  }

  /** Проверяет, что папка принадлежит той же секции и владельцу (иначе 404). */
  async assertFolderCompatible(
    folderId: string,
    section: string,
    ownerId: string | null,
    tx: Parameters<Parameters<TransactionRunner['run']>[0]>[0],
  ): Promise<void> {
    const folder = await this.repo.findFolderById(folderId, tx);
    const expectedOwner = section === 'personal' ? ownerId : null;
    if (!folder || folder.section !== section || folder.ownerId !== expectedOwner) {
      throw new DomainException(
        ErrorCode.REPORT_FOLDER_NOT_FOUND,
        'Папка не найдена',
        undefined,
        404,
      );
    }
  }
}

/** Создаёт пустой валидный документ полотна v2 для нового отчёта. */
export function createEmptyReportDocument(): DashboardDocumentV2 {
  return {
    schemaVersion: 2,
    layoutSettings: { widthMode: 'standard' },
    defaults: { period: '30d' },
    globalFilters: [],
    pages: [{ id: 'main', title: 'Основная', widgets: [] }],
  };
}
