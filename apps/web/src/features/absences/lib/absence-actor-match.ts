import {
  isActorToken,
  type ActorToken,
  type RoleMembers,
  type UserListItem,
} from '@nodus/contracts';

import type { DepartmentOption } from '../../../shared/api/departments-list.js';
import {
  isFilterConditionValue,
  type FilterState,
  type FilterValue,
} from '../../../shared/views/list-filters.js';

/** Контекст клиентского сопоставления `ActorToken` в фильтрах графика отсутствий. */
export interface AbsenceActorFilterContext {
  /** Идентификатор текущего авторизованного пользователя для токена `{ kind: 'me' }`. */
  meId?: string;
  /** Плоский список управленческих подразделений для обхода дерева и поиска руководителей. */
  departments: readonly DepartmentOption[];
  /** Индекс пользователей по ID для проверки статуса и принадлежности к подразделению. */
  usersById: ReadonlyMap<string, UserListItem>;
  /** Загруженный состав ролей (`GET /directory/roles/:id/members`) по `roleId`. */
  roleMembersByRoleId?: ReadonlyMap<string, RoleMembers>;
  /** Кэш активных поддеревьев подразделений (`deptId -> Set<deptId>`). */
  activeScopeOf: (departmentId: string) => ReadonlySet<string>;
}

/**
 * Активное подразделение и все активные вложенные подотделы.
 * Не углубляется в неактивные ветки дерева (совпадает с CTE в `FilterActorResolverProvider`).
 */
export function activeDepartmentScope(
  departments: readonly DepartmentOption[],
  departmentId: string,
): Set<string> {
  const scope = new Set<string>();
  const start = departments.findIndex((item) => item.id === departmentId);
  const root = departments[start];
  if (!root || root.isActive === false) return scope;
  scope.add(root.id);
  let skipBelowDepth: number | null = null;
  for (let index = start + 1; index < departments.length; index += 1) {
    const item = departments[index];
    if (!item || item.depth <= root.depth) break;
    if (skipBelowDepth !== null) {
      if (item.depth > skipBelowDepth) continue;
      skipBelowDepth = null;
    }
    if (item.isActive === false) {
      skipBelowDepth = item.depth;
      continue;
    }
    scope.add(item.id);
  }
  return scope;
}

/** Собирает уникальные `roleId` из токенов `ActorToken` в полях фильтра `user` и `manager`. */
export function collectActiveRoleIds(filters: FilterState): string[] {
  const ids = new Set<string>();
  for (const key of ['user', 'manager'] as const) {
    const val = filters[key];
    if (!isFilterConditionValue(val) || val.value === undefined) continue;
    const list = Array.isArray(val.value) ? val.value : [val.value];
    for (const item of list) {
      if (isActorToken(item) && item.kind === 'role') ids.add(item.id);
    }
  }
  return [...ids];
}

/** Проверяет принадлежность кандидата одному токену `ActorToken`. */
function matchSingleToken(
  candidateId: string,
  token: ActorToken,
  ctx: AbsenceActorFilterContext,
): boolean {
  const candidate = ctx.usersById.get(candidateId);
  switch (token.kind) {
    case 'me':
      return Boolean(ctx.meId && candidateId === ctx.meId);
    case 'user':
      return candidateId === token.id;
    case 'department': {
      if (!candidate || candidate.status !== 'active' || !candidate.departmentId) return false;
      if (token.includeSubdepartments) {
        return ctx.departments.length > 0
          ? ctx.activeScopeOf(token.id).has(candidate.departmentId)
          : candidate.departmentId === token.id;
      }
      if (ctx.departments.length > 0) {
        const dept = ctx.departments.find((item) => item.id === token.id);
        if (!dept || dept.isActive === false) return false;
      }
      return candidate.departmentId === token.id;
    }
    case 'department_head': {
      if (!candidate || candidate.status !== 'active') return false;
      const dept = ctx.departments.find((item) => item.id === token.id);
      return Boolean(dept && dept.isActive !== false && dept.headId === candidateId);
    }
    case 'role': {
      const members = ctx.roleMembersByRoleId?.get(token.id);
      if (!members || !candidate || candidate.status !== 'active') return false;
      if (members.users.some((u) => u.id === candidateId)) return true;
      if (!candidate.departmentId) return false;
      return members.departments.some((d) =>
        ctx.departments.length > 0
          ? ctx.activeScopeOf(d.id).has(candidate.departmentId!)
          : candidate.departmentId === d.id,
      );
    }
  }
}

/**
 * Сопоставляет значение поля `person` (`user` или `manager`) с кандидатом:
 * поддерживает строковые ID, `ActorToken` (`me`, `user`, `department`, `department_head`, `role`),
 * операторы `in` / `not_in` / `eq` / `ne` / `empty` / `not_empty`.
 */
export function matchAbsenceActorField(
  candidateId: string | null | undefined,
  value: FilterValue,
  ctx: AbsenceActorFilterContext,
  options?: { hasServerMatch?: boolean },
): boolean {
  if (typeof value === 'string') {
    return value === 'me' ? Boolean(ctx.meId && candidateId === ctx.meId) : candidateId === value;
  }
  if (!isFilterConditionValue(value)) return true;
  if (value.op === 'empty') return !candidateId;
  if (value.op === 'not_empty') return Boolean(candidateId);

  const rawList = Array.isArray(value.value)
    ? value.value
    : value.value !== undefined
      ? [value.value]
      : [];
  const tokens = rawList.filter(
    (item): item is ActorToken | string => isActorToken(item) || typeof item === 'string',
  );
  if (tokens.length === 0) return true;

  // Пока состав хотя бы одной роли ещё грузится с сервера, опираемся на серверную выборку отсутствий.
  const hasPendingRole = tokens.some(
    (item) => isActorToken(item) && item.kind === 'role' && !ctx.roleMembersByRoleId?.has(item.id),
  );
  if (hasPendingRole && options?.hasServerMatch !== undefined) {
    return options.hasServerMatch;
  }

  const isNegated = value.op === 'ne' || value.op === 'not_in';
  if (!candidateId) return isNegated;

  const matched = tokens.some((item) =>
    typeof item === 'string'
      ? item === 'me'
        ? Boolean(ctx.meId && candidateId === ctx.meId)
        : candidateId === item
      : matchSingleToken(candidateId, item, ctx),
  );
  return isNegated ? !matched : matched;
}
