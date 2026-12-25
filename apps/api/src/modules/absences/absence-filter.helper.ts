import {
  customFieldIdOfKey,
  ErrorCode,
  extractActorTokens,
  type Absence,
  type AuthUser,
  type FilterGroup,
} from '@nodus/contracts';

import { DomainException } from '../../core/errors/domain-exception.js';
import { evalFilterTree, type FilterEvalSpec } from '../../core/lists/filter-tree-eval.js';
import {
  EMPTY_RESOLVED_ACTORS,
  type FilterActorResolver,
} from '../../core/ports/filter-actor-resolver.port.js';
import type { OrgStructureReader } from '../../core/ports/org-structure.port.js';
import type { SavedViewReader } from '../views/ports/saved-view-reader.port.js';

/** Запись отсутствия для пост-масочной фильтрации Контура Б (#1319). */
export interface MaskedAbsenceTarget {
  dto: Absence;
  departmentId: string | null;
}

/** Спецификация системных полей `LIST_SYSTEM_FIELDS_BY_ENTITY.absence` после маскировки DTO. */
export const ABSENCE_EVAL_SPEC: FilterEvalSpec<MaskedAbsenceTarget> = {
  fields: {
    user: { kind: 'actor', get: (row) => row.dto.userId },
    department: { kind: 'department', get: (row) => row.departmentId },
    // `dto.type` уже прошёл маскировку `publicAbsenceType`: чужие прогулы видны как `other`.
    type: { kind: 'scalar', get: (row) => row.dto.type },
    status: { kind: 'scalar', get: (row) => row.dto.status },
    hasAbsence: { kind: 'boolean', get: () => true },
    dateFrom: { kind: 'date', get: (row) => row.dto.startDate },
    dateTo: { kind: 'date', get: (row) => row.dto.endDate },
  },
};

function hasFilterField(
  trees: ReadonlyArray<FilterGroup | null | undefined>,
  targetField: string,
): boolean {
  for (const tree of trees) {
    if (!tree) continue;
    for (const item of tree.items) {
      if (item.kind === 'rule') {
        if (item.field === targetField) return true;
      } else if (item.items.some((rule) => rule.field === targetField)) {
        return true;
      }
    }
  }
  return false;
}

function assertAbsenceTreeFields(tree: FilterGroup, tolerateUnknownCustomFields: boolean): void {
  for (const item of tree.items) {
    const rules = item.kind === 'rule' ? [item] : item.items;
    for (const rule of rules) {
      if (customFieldIdOfKey(rule.field) !== null) {
        if (tolerateUnknownCustomFields) continue;
        throw new DomainException(
          ErrorCode.LIST_FIELD_INVALID,
          'Filter field is not applicable',
          { field: rule.field, reason: 'custom_fields_not_supported' },
          422,
        );
      }
      if (!Object.hasOwn(ABSENCE_EVAL_SPEC.fields, rule.field)) {
        throw new DomainException(
          ErrorCode.LIST_FIELD_INVALID,
          'Filter field is not applicable',
          { field: rule.field, reason: 'unknown_field' },
          422,
        );
      }
    }
  }
}

/** Строгий шаблон UUID — отсекает произвольные строки до передачи в Prisma `@db.Uuid` (#1873). */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Извлекает валидные UUID конкретных сотрудников из позитивных (`eq`/`in`) правил поля `user` (#1873). */
export function extractExplicitPositiveUserIds(
  trees: ReadonlyArray<FilterGroup | null | undefined>,
): string[] {
  const ids = new Set<string>();
  const collectValue = (val: unknown) => {
    if (typeof val === 'string' && UUID_RE.test(val)) {
      ids.add(val);
    } else if (
      val &&
      typeof val === 'object' &&
      (val as { kind?: unknown }).kind === 'user' &&
      typeof (val as { id?: unknown }).id === 'string' &&
      UUID_RE.test((val as { id: string }).id)
    ) {
      ids.add((val as { id: string }).id);
    }
  };
  for (const tree of trees) {
    if (!tree) continue;
    for (const item of tree.items) {
      const rules = item.kind === 'rule' ? [item] : item.items;
      for (const rule of rules) {
        if (rule.field !== 'user' || (rule.op !== 'eq' && rule.op !== 'in')) continue;
        if (Array.isArray(rule.value)) {
          for (const entry of rule.value) collectValue(entry);
        } else {
          collectValue(rule.value);
        }
      }
    }
  }
  return [...ids];
}

/**
 * Пост-масочная фильтрация списка отсутствий (Контур Б, I-F4):
 * вызывается строго ПОСЛЕ `publicAbsenceType` и маскировки приватных полей DTO.
 */
export async function filterMaskedAbsences(input: {
  items: readonly Absence[];
  actor: AuthUser;
  viewId?: string;
  /** Уже разрешённое дерево сохранённого вида (избегает повторного чтения `savedViews`). */
  resolvedViewTree?: FilterGroup | null;
  filterTree?: FilterGroup;
  savedViews?: SavedViewReader;
  actorResolver?: FilterActorResolver;
  org?: OrgStructureReader;
}): Promise<Absence[]> {
  const { items, actor, viewId, resolvedViewTree, filterTree, savedViews, actorResolver, org } =
    input;
  const viewTree: FilterGroup | null =
    resolvedViewTree !== undefined
      ? resolvedViewTree
      : viewId && savedViews
        ? await savedViews.resolveFilterTree(viewId, 'absence', actor)
        : null;
  if (viewTree) assertAbsenceTreeFields(viewTree, true);
  if (filterTree) assertAbsenceTreeFields(filterTree, false);

  const tokens = extractActorTokens([viewTree, filterTree]);
  const resolvedActors =
    tokens.length > 0 && actorResolver
      ? await actorResolver.resolveTokens(actor, tokens)
      : EMPTY_RESOLVED_ACTORS;

  let deptByUser = new Map<string, string | null>();
  if (hasFilterField([viewTree, filterTree], 'department') && org && items.length > 0) {
    const uniqueUserIds = [...new Set(items.map((item) => item.userId))];
    if (org.departmentsOf) {
      deptByUser = await org.departmentsOf(uniqueUserIds);
    } else {
      const pairs = await Promise.all(
        uniqueUserIds.map(async (id) => [id, await org.departmentOf(id)] as const),
      );
      deptByUser = new Map(pairs);
    }
  }

  const now = new Date();
  return items.filter((dto) => {
    const target: MaskedAbsenceTarget = {
      dto,
      departmentId: deptByUser.get(dto.userId) ?? null,
    };
    if (
      viewTree &&
      !evalFilterTree(viewTree, target, ABSENCE_EVAL_SPEC, resolvedActors, now, {
        tolerateUnknownCustomFields: true,
      })
    ) {
      return false;
    }
    if (
      filterTree &&
      !evalFilterTree(filterTree, target, ABSENCE_EVAL_SPEC, resolvedActors, now, {
        tolerateUnknownCustomFields: false,
      })
    ) {
      return false;
    }
    return true;
  });
}
