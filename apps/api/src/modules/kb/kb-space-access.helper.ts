import { ErrorCode, type KbSpaceAccessRuleInput } from '@nodus/contracts';

import { DomainException } from '../../core/errors/domain-exception.js';
import type { OrgStructureReader } from '../../core/ports/org-structure.port.js';
import type { RoleMembershipReader } from '../../core/ports/role-membership.port.js';
import type { UserProfileReader } from '../../core/ports/user-profile.port.js';
import { buildBaseSpaceSlug, withSlugSuffix } from './kb-content.utils.js';

/**
 * Хелперы валидации субъектов прав доступа и куратора базы знаний (#1208).
 * Вынесены из `KbSpacesService` для соблюдения I5 (≤ 300 строк).
 */

/** Удаляет дубликаты правил доступа по тройке `(subjectKind, subjectId, level)`. */
export function deduplicateKbAccessRules(
  rules: readonly KbSpaceAccessRuleInput[],
): KbSpaceAccessRuleInput[] {
  const seen = new Set<string>();
  const unique: KbSpaceAccessRuleInput[] = [];
  for (const rule of rules) {
    const key = `${rule.subjectKind}:${rule.subjectId}:${rule.level}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(rule);
  }
  return unique;
}

/** Проверяет существование всех ролей, подразделений и сотрудников в правилах доступа. */
export async function validateKbAccessSubjects(
  rules: readonly KbSpaceAccessRuleInput[],
  ports: {
    roles: RoleMembershipReader;
    org: OrgStructureReader;
    users: UserProfileReader;
  },
): Promise<void> {
  if (rules.length === 0) return;
  const roleIds = [
    ...new Set(rules.filter((r) => r.subjectKind === 'role').map((r) => r.subjectId)),
  ];
  const deptIds = [
    ...new Set(rules.filter((r) => r.subjectKind === 'department').map((r) => r.subjectId)),
  ];
  const userIds = [
    ...new Set(rules.filter((r) => r.subjectKind === 'user').map((r) => r.subjectId)),
  ];

  const [foundRoles, foundDepts, foundUsers] = await Promise.all([
    roleIds.length > 0 && ports.roles.roleRefs
      ? ports.roles.roleRefs(roleIds)
      : Promise.resolve([]),
    deptIds.length > 0 ? ports.org.departmentRefs(deptIds) : Promise.resolve([]),
    userIds.length > 0 ? ports.users.findRefs(userIds) : Promise.resolve([]),
  ]);

  if (
    foundRoles.length !== roleIds.length ||
    foundDepts.length !== deptIds.length ||
    foundUsers.length !== userIds.length
  ) {
    throw new DomainException(
      ErrorCode.KB_ACCESS_SUBJECT_INVALID,
      'One or more access subjects do not exist',
    );
  }
}

/** Проверяет существование сотрудника (куратора базы знаний) в каталоге пользователей. */
export async function assertKbUserExists(users: UserProfileReader, userId: string): Promise<void> {
  const found = await users.findRefs([userId]);
  if (found.length === 0) {
    throw new DomainException(ErrorCode.KB_ACCESS_SUBJECT_INVALID, 'Curator user does not exist');
  }
}

/** Подбирает свободный URL-слаг базы знаний с суффиксом `-2..-99` при коллизии. */
export async function allocateUniqueKbSpaceSlug(
  kind: 'corporate' | 'project',
  name: string,
  projectId: string | null,
  slugExists: (candidate: string) => Promise<boolean>,
): Promise<string> {
  const base = buildBaseSpaceSlug(kind, name, projectId ?? undefined);
  for (let attempt = 1; attempt <= 99; attempt++) {
    const candidate = withSlugSuffix(base, attempt);
    if (!(await slugExists(candidate))) return candidate;
  }
  return withSlugSuffix(base, Math.floor(Date.now() % 100_000));
}
