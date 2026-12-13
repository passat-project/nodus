import type { Department, DepartmentNode, OrgUnitKind, UserListItem } from '@nodus/contracts';

import { activeStaffCount } from '../../lib/staff-count.js';
import { departmentIds } from './org-ids.js';
import { userIds } from './users.js';

/**
 * Демо-оргструктура (#84, модель M2 #18). Только управленческая (#1060):
 * ПассатПроект → [Проектное → BIM-отдел, Административное]; руководитель
 * BIM-отдела подчиняется главе «Проектного» — с #923 (ADR-0053) подчинённость
 * производна от дерева, ручных «мимо дерева» связей нет. Юридические
 * справочники удалены и в демо-данных не заводятся.
 */
export const demoDepartments: Department[] = [
  {
    id: departmentIds.company,
    name: 'ПассатПроект',
    kind: 'management',
    parentId: null,
    headId: userIds.shaiderova,
    deputyIds: [],
    sortOrder: 0,
    layoutColumn: null,
    isActive: true,
  },
  {
    id: departmentIds.project,
    name: 'Проектное',
    kind: 'management',
    parentId: departmentIds.company,
    headId: userIds.vinnichek,
    deputyIds: [userIds.kuralenya],
    sortOrder: 0,
    layoutColumn: null,
    isActive: true,
  },
  {
    id: departmentIds.bim,
    name: 'BIM-отдел',
    kind: 'management',
    parentId: departmentIds.project,
    headId: userIds.klimovich,
    deputyIds: [userIds.klevantovich],
    sortOrder: 0,
    layoutColumn: null,
    isActive: true,
  },
  {
    id: departmentIds.admin,
    name: 'Административное',
    kind: 'management',
    parentId: departmentIds.company,
    headId: userIds.karpovich,
    deputyIds: [],
    sortOrder: 1,
    layoutColumn: null,
    isActive: true,
  },
];

/** Принадлежность сотрудника управленческой структуре (#1060: юр. поля
 *  сотрудника удалены, юр. каталог сотрудников не содержит). */
export function departmentOfUser(user: UserListItem, kind: OrgUnitKind): string | null {
  return kind === 'management' ? user.departmentId : null;
}

/** Перевод сотрудника в другое подразделение снимает его руководящие роли
 *  СТАРОГО узла (как `users-transfer.ts`, #946): глава/зам живут в своём
 *  отделе. `keepDepartmentId` — целевой узел: место в нём сохраняется. */
export function clearLeadershipSeats(
  source: readonly Department[],
  userId: string,
  keepDepartmentId: string | null,
): Department[] {
  const keep = keepDepartmentId?.toLowerCase() ?? null;
  const target = userId.toLowerCase();
  return source.map((department) => {
    if (department.id.toLowerCase() === keep) return department;
    const isHead = department.headId?.toLowerCase() === target;
    const deputies = department.deputyIds.filter((id) => id.toLowerCase() !== target);
    if (!isHead && deputies.length === department.deputyIds.length) return department;
    return { ...department, headId: isHead ? null : department.headId, deputyIds: deputies };
  });
}

/**
 * Лес корней DepartmentNode для вида (контракт GET /directory/departments/tree?kind=):
 * children рекурсивно по parentId (сортировка sortOrder), memberCount —
 * НЕ-рекурсивно (прикреплённые к подразделению), денормализованные
 * руководитель/заместители — для UI без второго запроса.
 */
export function buildDepartmentTree(
  kind: OrgUnitKind,
  users: UserListItem[],
  source: Department[] = demoDepartments,
): DepartmentNode[] {
  const ofKind = source.filter((d) => d.kind === kind && d.isActive);
  const nameOf = (id: string | null): string | null =>
    id === null ? null : (users.find((u) => u.id === id)?.displayName ?? null);

  function node(department: Department): DepartmentNode {
    const children = ofKind
      .filter((d) => d.parentId === department.id)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map(node);
    return {
      ...department,
      headName: nameOf(department.headId),
      deputies: department.deputyIds.map((deputyId) => ({
        id: deputyId,
        displayName: nameOf(deputyId) ?? '',
      })),
      // Штат подразделения (#723): как `memberCount` API
      // (`departments.repository.ts` — `members: { where: { status: 'active' } }`),
      // уволенные в число не входят, но остаются видимыми в панели.
      memberCount: activeStaffCount(
        users.filter((u) => departmentOfUser(u, kind) === department.id),
      ),
      children,
    };
  }

  const ids = new Set(ofKind.map((d) => d.id));
  return ofKind
    .filter((d) => d.parentId === null || !ids.has(d.parentId))
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map(node);
}
