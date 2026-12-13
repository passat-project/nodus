import { Inject, Injectable, Optional } from '@nestjs/common';
import { ErrorCode, Permission, type AuthUser } from '@nodus/contracts';

import type { Prisma } from '../../generated/prisma/client.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import {
  ORG_STRUCTURE_READER,
  type OrgStructureReader,
} from '../../core/ports/org-structure.port.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../core/ports/role-membership.port.js';
import { PROJECT_READER, type ProjectReader } from '../projects/ports/project-reader.port.js';
import type { ReportRecord, ReportShareRecord } from './reports.repository.js';

/** Эффективные права пользователя на конкретный отчёт (#1466, C6, C8). */
export interface ReportEffectiveAccess {
  readonly canView: boolean;
  readonly canEdit: boolean;
  readonly canShare: boolean;
  readonly canDelete: boolean;
}

/** Предзагруженный батч-кэш прав по проектным отчётам (устраняет N+1 в списках, DATA #1466). */
export interface ProjectAccessPreload {
  readonly visibleProjectIds: ReadonlySet<string>;
  readonly supervisorProjectIds: ReadonlySet<string>;
}
/** Субъектные множества актёра (роли + цепочка управленческих подразделений). */
export interface ActorSubjects {
  readonly userId: string;
  readonly permissions: readonly string[];
  readonly roleIds: ReadonlySet<string>;
  readonly departmentIds: ReadonlySet<string>;
}

/** Строит SQL-фильтр видимости отчётов для выборки без загрузки чужих личных записей в RAM. */
export function buildReportVisibilityWhere(
  section: 'shared' | 'personal' | 'templates',
  subjects: ActorSubjects,
): Prisma.ReportWhereInput {
  if (section === 'templates') return { section: 'templates' };
  const shareOr: Prisma.ReportShareWhereInput[] = [
    { subjectKind: 'all' },
    { subjectKind: 'user', subjectId: subjects.userId },
  ];
  if (subjects.roleIds.size > 0) {
    shareOr.push({ subjectKind: 'role', subjectId: { in: [...subjects.roleIds] } });
  }
  if (subjects.departmentIds.size > 0) {
    shareOr.push({ subjectKind: 'department', subjectId: { in: [...subjects.departmentIds] } });
  }
  if (section === 'shared' && subjects.permissions.includes(Permission.REPORTS_MANAGE_ALL)) {
    return { section: 'shared' };
  }
  return {
    section,
    OR: [{ ownerId: subjects.userId }, { shares: { some: { OR: shareOr } } }],
  };
}

/**
 * Единая точка расчёта ACL и видимости отчётов (#1466):
 * - fail-closed для `shared` при пустом `report_shares`;
 * - `reports.manage_all` НЕ открывает чужие `personal` и секретные `project`;
 * - `canEdit` через share НЕ даёт `canShare`/`canDelete` (C8);
 * - отсутствие права просмотра всегда отдаёт 404 `REPORT_NOT_FOUND` (без оракула, I8).
 */
@Injectable()
export class ReportsAccessService {
  constructor(
    @Inject(ROLE_MEMBERSHIP_READER) private readonly roles: RoleMembershipReader,
    @Inject(ORG_STRUCTURE_READER) private readonly org: OrgStructureReader,
    @Optional() @Inject(PROJECT_READER) private readonly projectReader?: ProjectReader,
  ) {}

  /** Загружает эффективные роли и цепочку подразделений актёра один раз на запрос. */
  async resolveSubjects(actor: Pick<AuthUser, 'id' | 'permissions'>): Promise<ActorSubjects> {
    const [roleIds, deptIds] = await Promise.all([
      this.roles.effectiveRoleIds(actor.id),
      this.org.departmentAncestorIds(actor.id),
    ]);
    return {
      userId: actor.id,
      permissions: actor.permissions,
      roleIds: new Set(roleIds),
      departmentIds: new Set(deptIds),
    };
  }

  /** Батчево предзагружает видимость и права руководства по уникальным `projectId` списка отчётов. */
  async preloadProjectAccess(
    reports: readonly ReportRecord[],
    subjects: ActorSubjects,
  ): Promise<ProjectAccessPreload | undefined> {
    const projectIds = [
      ...new Set(
        reports.filter((r) => r.section === 'project' && r.projectId).map((r) => r.projectId!),
      ),
    ];
    if (projectIds.length === 0 || !this.projectReader) return undefined;
    const actor = { id: subjects.userId, permissions: subjects.permissions };
    const refs = await this.projectReader.refsFor(actor, projectIds);
    const visibleProjectIds = new Set(refs.map((r) => r.id));
    const supervisorProjectIds = new Set<string>();
    if (!subjects.permissions.includes(Permission.PROJECT_MANAGE) && visibleProjectIds.size > 0) {
      // Один батчевый запрос вместо N+1 `projectTaskRights` по каждому проекту.
      const rolesByProject = await this.projectReader.rolesIn(subjects.userId, [
        ...visibleProjectIds,
      ]);
      for (const [pid, roleList] of Object.entries(rolesByProject)) {
        if (roleList.includes('manager') || roleList.includes('assistant')) {
          supervisorProjectIds.add(pid);
        }
      }
    }
    return { visibleProjectIds, supervisorProjectIds };
  }

  /** Вычисляет матрицу прав `{ canView, canEdit, canShare, canDelete }` для одного отчёта. */
  async resolveAccess(
    report: ReportRecord,
    subjects: ActorSubjects,
    projectCache?: ProjectAccessPreload,
  ): Promise<ReportEffectiveAccess> {
    const hasManageShared = subjects.permissions.includes(Permission.REPORTS_MANAGE_SHARED);
    const hasManageAll = subjects.permissions.includes(Permission.REPORTS_MANAGE_ALL);
    const isOwner = report.ownerId === subjects.userId;

    // 1. Шаблоны — галерея видна всем; правка и удаление по `reports.manage_shared` / `manage_all`.
    if (report.section === 'templates') {
      const canManage = hasManageShared || hasManageAll;
      return {
        canView: true,
        canEdit: canManage,
        canShare: false,
        canDelete: canManage && !report.isSystem,
      };
    }

    // 2. Проектный отчёт — видимость строго наследует видимость проекта (секретные не утекают даже в manage_all!).
    if (report.section === 'project') {
      if (!report.projectId || !this.projectReader) {
        return { canView: false, canEdit: false, canShare: false, canDelete: false };
      }
      let canManageProject: boolean;
      if (projectCache) {
        if (!projectCache.visibleProjectIds.has(report.projectId)) {
          return { canView: false, canEdit: false, canShare: false, canDelete: false };
        }
        canManageProject =
          subjects.permissions.includes(Permission.PROJECT_MANAGE) ||
          projectCache.supervisorProjectIds.has(report.projectId);
      } else {
        const actor = { id: subjects.userId, permissions: subjects.permissions };
        const refs = await this.projectReader.refsFor(actor, [report.projectId]);
        if (refs.length === 0) {
          return { canView: false, canEdit: false, canShare: false, canDelete: false };
        }
        const rights = await this.projectReader.projectTaskRights(
          subjects.userId,
          report.projectId,
        );
        canManageProject =
          rights.supervisor || subjects.permissions.includes(Permission.PROJECT_MANAGE);
      }
      return {
        canView: true,
        canEdit: canManageProject,
        canShare: false,
        canDelete: canManageProject,
      };
    }

    // 3. Личный отчёт — автор или явный share; `reports.manage_all` НЕ открывает чужие личные!
    if (report.section === 'personal') {
      if (isOwner) {
        return { canView: true, canEdit: true, canShare: true, canDelete: true };
      }
      const shareLevel = matchShareLevel(report.shares, subjects);
      if (!shareLevel) {
        return { canView: false, canEdit: false, canShare: false, canDelete: false };
      }
      return {
        canView: true,
        canEdit: shareLevel === 'edit',
        canShare: false,
        canDelete: false,
      };
    }

    // 4. Общий отчёт (`shared`) — fail-closed при пустом `report_shares`.
    // `reports.manage_shared` даёт право создавать общие отчёты, но НЕ редактировать/шарить/удалять чужие.
    const shareLevel = matchShareLevel(report.shares, subjects);
    const canView = isOwner || hasManageAll || shareLevel !== null;
    if (!canView) {
      return { canView: false, canEdit: false, canShare: false, canDelete: false };
    }
    const canEdit = isOwner || hasManageAll || shareLevel === 'edit';
    const canShare = isOwner || hasManageAll;
    const canDelete = (isOwner || hasManageAll) && !report.isSystem;
    return { canView, canEdit, canShare, canDelete };
  }

  /** Проверяет право просмотра (иначе 404 без оракула). */
  assertCanView(access: ReportEffectiveAccess): void {
    if (!access.canView) {
      throw new DomainException(ErrorCode.REPORT_NOT_FOUND, 'Отчёт не найден', undefined, 404);
    }
  }

  /** Проверяет право правки (невидимый → 404, видимый без прав → 403). */
  assertCanEdit(access: ReportEffectiveAccess): void {
    this.assertCanView(access);
    if (!access.canEdit) {
      throw new DomainException(
        ErrorCode.REPORT_FORBIDDEN,
        'Нет прав на изменение отчёта',
        undefined,
        403,
      );
    }
  }

  /** Проверяет право управления шарингом (C6, C8). */
  assertCanShare(access: ReportEffectiveAccess): void {
    this.assertCanView(access);
    if (!access.canShare) {
      throw new DomainException(
        ErrorCode.REPORT_FORBIDDEN,
        'Нет прав на настройку доступа',
        undefined,
        403,
      );
    }
  }

  /** Проверяет право удаления отчёта (C8). */
  assertCanDelete(access: ReportEffectiveAccess): void {
    this.assertCanView(access);
    if (!access.canDelete) {
      throw new DomainException(
        ErrorCode.REPORT_FORBIDDEN,
        'Нет прав на удаление отчёта',
        undefined,
        403,
      );
    }
  }

  /** Проверяет право создания отчёта в указанной секции (C6 для `project`). */
  async assertCanCreateInSection(
    section: 'shared' | 'personal' | 'templates' | 'project',
    projectId: string | null | undefined,
    actor: AuthUser,
  ): Promise<void> {
    if (section === 'personal') return;
    if (section === 'shared' || section === 'templates') {
      const ok =
        actor.permissions.includes(Permission.REPORTS_MANAGE_SHARED) ||
        actor.permissions.includes(Permission.REPORTS_MANAGE_ALL);
      if (!ok) {
        throw new DomainException(
          ErrorCode.REPORT_FORBIDDEN,
          'Нет прав на создание общего отчёта',
          undefined,
          403,
        );
      }
      return;
    }
    // `section === 'project'` — требуется видимость и право руководства проектом / `project.manage` (C6).
    if (!projectId || !this.projectReader) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'projectId обязателен для проектного отчёта',
      );
    }
    const refs = await this.projectReader.refsFor(actor, [projectId]);
    if (refs.length === 0) {
      throw new DomainException(ErrorCode.REPORT_NOT_FOUND, 'Проект не найден', undefined, 404);
    }
    const rights = await this.projectReader.projectTaskRights(actor.id, projectId);
    if (!rights.supervisor && !actor.permissions.includes(Permission.PROJECT_MANAGE)) {
      throw new DomainException(
        ErrorCode.REPORT_FORBIDDEN,
        'Создавать отчёты проекта может руководство проекта или администратор проектов',
        undefined,
        403,
      );
    }
  }
}

/** Определяет максимальный уровень доступа (`edit` > `view` > `null`) из правил `report_shares`. */
function matchShareLevel(
  shares: readonly ReportShareRecord[],
  subjects: ActorSubjects,
): 'view' | 'edit' | null {
  let matched: 'view' | 'edit' | null = null;
  for (const rule of shares) {
    const hit =
      rule.subjectKind === 'all' ||
      (rule.subjectKind === 'user' && rule.subjectId === subjects.userId) ||
      (rule.subjectKind === 'role' &&
        rule.subjectId !== null &&
        subjects.roleIds.has(rule.subjectId)) ||
      (rule.subjectKind === 'department' &&
        rule.subjectId !== null &&
        subjects.departmentIds.has(rule.subjectId));
    if (!hit) continue;
    if (rule.level === 'edit') return 'edit';
    matched = 'view';
  }
  return matched;
}
