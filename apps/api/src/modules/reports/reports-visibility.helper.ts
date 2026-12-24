import { Permission } from '@nodus/contracts';

import type { Prisma } from '../../generated/prisma/client.js';

/** Субъектные множества актёра (роли + цепочка управленческих подразделений). */
export interface ActorSubjects {
  readonly userId: string;
  readonly permissions: readonly string[];
  readonly roleIds: ReadonlySet<string>;
  readonly departmentIds: ReadonlySet<string>;
}

/** Строит SQL-фильтр видимости для плоского `GET /reports` ДО применения `take` (без загрузки чужих записей в RAM). */
export function buildReportListVisibilityWhere(
  subjects: ActorSubjects,
  opts: {
    section?: 'shared' | 'personal' | 'templates' | 'project';
    scopeKind?: string;
    projectId?: string;
    visibleProjectIds?: readonly string[];
  },
): Prisma.ReportWhereInput {
  const baseFilter: Prisma.ReportWhereInput = {
    ...(opts.scopeKind ? { scopeKind: opts.scopeKind } : {}),
    ...(opts.projectId ? { projectId: opts.projectId } : {}),
  };
  const projectWhere = (): Prisma.ReportWhereInput => {
    const rawIds = opts.visibleProjectIds ?? [];
    const ids = opts.projectId ? rawIds.filter((id) => id === opts.projectId) : rawIds;
    if (ids.length === 0) return { id: { in: [] } };
    return { section: 'project', projectId: { in: [...ids] } };
  };
  if (opts.section === 'project') {
    return { ...baseFilter, ...projectWhere() };
  }
  if (opts.section) {
    return { ...baseFilter, ...buildReportVisibilityWhere(opts.section, subjects) };
  }
  const orBranches: Prisma.ReportWhereInput[] = [
    buildReportVisibilityWhere('shared', subjects),
    buildReportVisibilityWhere('personal', subjects),
    buildReportVisibilityWhere('templates', subjects),
  ];
  if (opts.visibleProjectIds && opts.visibleProjectIds.length > 0) {
    orBranches.push(projectWhere());
  }
  return { ...baseFilter, OR: orBranches };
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
