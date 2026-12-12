import {
  ErrorCode,
  Permission,
  type AuthUser,
  type UpdateReportBody,
  type UpdateReportSharesBody,
} from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import type { RoleMembershipReader } from '../../core/ports/role-membership.port.js';
import type { UserProfileReader } from '../../core/ports/user-profile.port.js';
import type { ReportRecord, ReportShareRecord } from './reports.repository.js';

/** Результат маршрутизации realtime-события отчёта в `apps/gateway`. */
export interface ReportRealtimeRouting {
  readonly realtimeBroadcast?: true;
  readonly audience?: string[];
}

/**
 * Разворачивает набор правил `report_shares` в множество `userId` батчево и в рамках `tx`
 * (0 N+1 и без обращений к пулу мимо транзакции, DATA/SEC #1466).
 */
export async function expandShareAudience(
  shares: readonly ReportShareRecord[],
  deps: { roles: RoleMembershipReader; profiles: UserProfileReader },
  tx?: TransactionClient,
): Promise<Set<string>> {
  const audience = new Set<string>();
  const roleIds: string[] = [];
  const deptIds: string[] = [];
  let needAll = false;

  for (const s of shares) {
    if (s.subjectKind === 'user' && s.subjectId) audience.add(s.subjectId);
    else if (s.subjectKind === 'role' && s.subjectId) roleIds.push(s.subjectId);
    else if (s.subjectKind === 'department' && s.subjectId) deptIds.push(s.subjectId);
    else if (s.subjectKind === 'all') needAll = true;
  }

  if (needAll && deps.profiles.listActiveIds) {
    const allIds = await deps.profiles.listActiveIds(tx);
    for (const id of allIds) audience.add(id);
    return audience;
  }

  if (roleIds.length > 0 && deps.roles.memberIdsOfRoles) {
    const roleUsers = await deps.roles.memberIdsOfRoles(roleIds, tx);
    for (const id of roleUsers) audience.add(id);
  }
  if (deptIds.length > 0) {
    if (deps.profiles.findIdsByDepartments) {
      const deptUsers = await deps.profiles.findIdsByDepartments(deptIds, tx);
      for (const id of deptUsers) audience.add(id);
    } else if (deps.profiles.findIdsByDepartment) {
      for (const did of deptIds) {
        const users = await deps.profiles.findIdsByDepartment(did, tx);
        for (const id of users) audience.add(id);
      }
    }
  }
  return audience;
}

/**
 * Вычисляет маршрутизацию realtime-события отчёта (I8/I9):
 * - `realtimeBroadcast: true` ТОЛЬКО для `templates` и `shared` с правилом `subjectKind === 'all'`;
 * - для `shared` с ограниченными `role`/`department`/`user` и для `personal` — строго адресная `audience`
 *   (в `shared` добавляются также держатели `reports.manage_all`, чтобы их дерево обновлялось без F5).
 */
export async function buildReportRealtimeRouting(
  report: ReportRecord,
  actorId: string,
  deps: { roles: RoleMembershipReader; profiles: UserProfileReader },
  opts?: {
    extraShares?: readonly ReportShareRecord[];
    extraUserIds?: readonly string[];
    tx?: TransactionClient;
  },
): Promise<ReportRealtimeRouting> {
  if (report.section === 'templates') {
    return { realtimeBroadcast: true };
  }
  const allShares = [...report.shares, ...(opts?.extraShares ?? [])];
  if (report.section === 'shared' && allShares.some((s) => s.subjectKind === 'all')) {
    return { realtimeBroadcast: true };
  }

  const audience = await expandShareAudience(allShares, deps, opts?.tx);
  audience.add(actorId);
  if (report.ownerId) audience.add(report.ownerId);
  for (const uid of opts?.extraUserIds ?? []) audience.add(uid);

  if (report.section === 'shared' && deps.roles.holdersOf) {
    const admins = await deps.roles.holdersOf(Permission.REPORTS_MANAGE_ALL, opts?.tx);
    for (const a of admins) audience.add(a.id);
  }
  return { audience: [...audience] };
}

/** Дедуплицирует правила доступа по `(subjectKind, subjectId)` с приоритетом `edit > view`. */
export function deduplicateShareRules(
  rules: UpdateReportSharesBody['rules'],
): { subjectKind: string; subjectId: string | null; level: string }[] {
  const map = new Map<string, { subjectKind: string; subjectId: string | null; level: string }>();
  for (const r of rules) {
    const subjectId = r.subjectKind === 'all' ? null : r.subjectId;
    const key = `${r.subjectKind}:${subjectId ?? 'all'}`;
    const prev = map.get(key);
    if (!prev || r.level === 'edit') {
      map.set(key, { subjectKind: r.subjectKind, subjectId, level: r.level });
    }
  }
  return [...map.values()];
}

/** Запрещает обычному сотруднику публиковать личный отчёт на всю компанию (`subjectKind === 'all'`). */
export function assertPersonalAllShareAllowed(
  section: string,
  rules: readonly { subjectKind: string }[],
  actor: AuthUser,
): void {
  const canPublishAll =
    actor.permissions.includes(Permission.REPORTS_MANAGE_SHARED) ||
    actor.permissions.includes(Permission.REPORTS_MANAGE_ALL);
  if (section === 'personal' && !canPublishAll && rules.some((r) => r.subjectKind === 'all')) {
    throw new DomainException(
      ErrorCode.REPORT_FORBIDDEN,
      'Публиковать личный отчёт на всю компанию могут только сотрудники с правом управления общими отчётами',
      undefined,
      403,
    );
  }
}

/** Проверяет право перемещения отчёта между папками (`personal` — владелец, `shared` — владелец или права). */
export function assertCanMoveReportFolder(
  record: ReportRecord,
  body: UpdateReportBody,
  actor: AuthUser,
): void {
  if (body.folderId === undefined) return;
  if (record.section === 'personal' && record.ownerId !== actor.id) {
    throw new DomainException(
      ErrorCode.REPORT_FORBIDDEN,
      'Перемещать личный отчёт по папкам может только его владелец',
      undefined,
      403,
    );
  }
  if (
    record.section === 'shared' &&
    record.ownerId !== actor.id &&
    !actor.permissions.includes(Permission.REPORTS_MANAGE_SHARED) &&
    !actor.permissions.includes(Permission.REPORTS_MANAGE_ALL)
  ) {
    throw new DomainException(
      ErrorCode.REPORT_FORBIDDEN,
      'Перемещать чужой общий отчёт по папкам могут только его владелец или администратор отчётов',
      undefined,
      403,
    );
  }
}
