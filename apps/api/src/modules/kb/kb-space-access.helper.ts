import {
  ErrorCode,
  Permission,
  type CreateKbSpaceInput,
  type KbSpaceAccessRuleInput,
} from '@nodus/contracts';

import { DomainException } from '../../core/errors/domain-exception.js';
import type { OrgStructureReader } from '../../core/ports/org-structure.port.js';
import type { RoleMembershipReader } from '../../core/ports/role-membership.port.js';
import type { UserProfileReader } from '../../core/ports/user-profile.port.js';
import type { KbAccessService, KbActor } from './kb-access.service.js';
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

/** Проверяет существование ролей/подразделений и активность сотрудников при добавлении или повышении прав (#1873).
 *  Для уже существующих участников матрицы (`existingUserLevels`), чей уровень доступа не повышается
 *  (`read→read`, `edit→edit`, `edit→read`), проверяется только существование (`findRefs`), чтобы
 *  увольнение прежнего участника не блокировало правку остальных правил; эскалация `read→edit` требует `active`. */
export async function validateKbAccessSubjects(
  rules: readonly KbSpaceAccessRuleInput[],
  ports: {
    roles: RoleMembershipReader;
    org: OrgStructureReader;
    users: UserProfileReader;
  },
  existingUserLevels?: ReadonlyMap<string, 'read' | 'edit'>,
): Promise<void> {
  if (rules.length === 0) return;
  const roleIds = [
    ...new Set(rules.filter((r) => r.subjectKind === 'role').map((r) => r.subjectId)),
  ];
  const deptIds = [
    ...new Set(rules.filter((r) => r.subjectKind === 'department').map((r) => r.subjectId)),
  ];
  const requestedUserLevels = new Map<string, 'read' | 'edit'>();
  for (const r of rules) {
    if (r.subjectKind !== 'user') continue;
    const prev = requestedUserLevels.get(r.subjectId);
    if (prev !== 'edit') requestedUserLevels.set(r.subjectId, r.level);
  }
  const activeRequiredIds: string[] = [];
  const keptUserIds: string[] = [];
  for (const [id, requestedLevel] of requestedUserLevels) {
    const existingLevel = existingUserLevels?.get(id);
    const isUnchangedOrDowngraded =
      existingLevel !== undefined && (existingLevel === 'edit' || requestedLevel === 'read');
    if (isUnchangedOrDowngraded) keptUserIds.push(id);
    else activeRequiredIds.push(id);
  }

  const [foundRoles, foundDepts, activeUsers, existingRefs] = await Promise.all([
    roleIds.length > 0 && ports.roles.roleRefs
      ? ports.roles.roleRefs(roleIds)
      : Promise.resolve([]),
    deptIds.length > 0 ? ports.org.departmentRefs(deptIds) : Promise.resolve([]),
    activeRequiredIds.length > 0
      ? ports.users.filterActiveUserIds(activeRequiredIds)
      : Promise.resolve([]),
    keptUserIds.length > 0 ? ports.users.findRefs(keptUserIds) : Promise.resolve([]),
  ]);

  if (
    foundRoles.length !== roleIds.length ||
    foundDepts.length !== deptIds.length ||
    activeUsers.length !== activeRequiredIds.length ||
    existingRefs.length !== keptUserIds.length
  ) {
    throw new DomainException(
      ErrorCode.KB_ACCESS_SUBJECT_INVALID,
      'One or more access subjects do not exist or are inactive',
    );
  }
}

/** Запрещает противоречивую пару режимов: ограниченное чтение + правка для всех (#1709). */
export function assertValidKbAccessModes(
  readMode: 'all' | 'restricted',
  editMode: 'all' | 'restricted',
): void {
  if (readMode === 'restricted' && editMode === 'all') {
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'Restricted knowledge base cannot allow editing for all employees',
    );
  }
}

/** Проверяет, что куратор базы знаний существует и является действующим сотрудником (#1873). */
export async function assertKbUserExists(users: UserProfileReader, userId: string): Promise<void> {
  const active = await users.filterActiveUserIds([userId]);
  if (active.length === 0) {
    throw new DomainException(
      ErrorCode.KB_ACCESS_SUBJECT_INVALID,
      'Curator user does not exist or is inactive',
    );
  }
}

/** Проверяет права и подготавливает нормализованные параметры создания корпоративной/проектной БЗ. */
export async function resolveCreateKbSpaceData(
  actor: KbActor,
  input: CreateKbSpaceInput,
  deps: {
    access: KbAccessService;
    roles: RoleMembershipReader;
    org: OrgStructureReader;
    users: UserProfileReader;
  },
): Promise<{
  kind: 'corporate' | 'project';
  projectId: string | null;
  name: string;
  description: string;
  icon: string;
  tone: number;
  readMode: 'all' | 'restricted';
  editMode: 'all' | 'restricted';
  projectEditMode: 'participants' | 'managers';
  curatorId: string | null;
  rules: KbSpaceAccessRuleInput[];
}> {
  let name = input.name ?? '';
  let readMode = input.readMode;
  let editMode = input.editMode;
  let projectId: string | null = null;
  let rules: KbSpaceAccessRuleInput[] = [];

  if (input.kind === 'corporate') {
    const canCreate =
      actor.permissions.includes(Permission.KB_SPACE_CREATE) ||
      actor.permissions.includes(Permission.KB_MANAGE_ALL);
    if (!canCreate) {
      throw new DomainException(ErrorCode.FORBIDDEN, 'Missing permission to create knowledge base');
    }
    assertValidKbAccessModes(readMode, editMode);
    rules = deduplicateKbAccessRules(input.accessRules ?? []);
    await validateKbAccessSubjects(rules, deps);
  } else {
    projectId = input.projectId ?? null;
    if (!projectId) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'projectId is required');
    }
    const rights = await deps.access.resolveProjectKbRights(projectId, actor, { fresh: true });
    if (!rights.visible) throw new DomainException(ErrorCode.NOT_FOUND, 'Project not found');
    if (rights.archived) {
      throw new DomainException(
        ErrorCode.KB_SPACE_READ_ONLY,
        'Project is archived; cannot create knowledge base',
      );
    }
    if (!rights.canManage) {
      throw new DomainException(
        ErrorCode.FORBIDDEN,
        'No permission to create project knowledge base',
      );
    }
    name = name || `База знаний: ${rights.projectName ?? 'Проект'}`;
    readMode = 'all';
    editMode = 'restricted';
  }

  // Защита от самоблокировки создателя без `kb.manage_all`: если куратор не выбран
  // (undefined или null), создатель автоматически назначается куратором (#1917).
  const hasManageAll = actor.permissions.includes(Permission.KB_MANAGE_ALL);
  const curatorId =
    input.curatorId === undefined || (input.curatorId === null && !hasManageAll)
      ? actor.id
      : input.curatorId;
  if (curatorId) await assertKbUserExists(deps.users, curatorId);

  return {
    kind: input.kind,
    projectId,
    name,
    description: input.description,
    icon: input.icon,
    tone: input.tone,
    readMode,
    editMode,
    projectEditMode: input.projectEditMode,
    curatorId,
    rules,
  };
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
