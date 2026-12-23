import type { DepartmentNode, UserListItem } from '@nodus/contracts';
import { getLayoutFallbackQuery } from '@nodus/contracts';

/**
 * Поиск по структуре (#768): отделы и АКТИВНЫЕ сотрудники одной
 * строкой. Дерево не фильтруется — выбор результата раскрывает предков,
 * центрирует канвас и открывает панель. Сотрудник без управленческого
 * отдела (или с архивным) показывается в главной карточке компании.
 */

export interface StructureSearchResults {
  departments: DepartmentNode[];
  employees: UserListItem[];
}

/** Все узлы дерева в порядке обхода (родитель раньше детей). */
export function flattenDepartmentNodes(roots: DepartmentNode[]): DepartmentNode[] {
  const list: DepartmentNode[] = [];
  const walk = (nodes: DepartmentNode[]) => {
    for (const node of nodes) {
      list.push(node);
      walk(node.children);
    }
  };
  walk(roots);
  return list;
}

/** Id всех активных отделов дерева (для «без подразделения»). */
export function activeDepartmentIds(roots: DepartmentNode[]): Set<string> {
  return new Set(flattenDepartmentNodes(roots).map((node) => node.id));
}

/** Главная карточка компании — первый корень (вердикт 12.11.2026). */
export function mainDepartmentId(roots: DepartmentNode[]): string | null {
  return roots[0]?.id ?? null;
}

/**
 * Отдел, в котором сотрудник показан в структуре: свой активный
 * управленческий, иначе главная карточка компании (нет/архив). Данные
 * `departmentId`/`managerId` при этом не переписываются — это отображение.
 */
export function structureDepartmentOf(
  user: UserListItem,
  activeIds: ReadonlySet<string>,
  mainId: string | null,
): string | null {
  if (user.departmentId && activeIds.has(user.departmentId)) return user.departmentId;
  return mainId;
}

/** Живой поиск по названиям отделов и ФИО/должностям активных с fallback по раскладке. */
export function searchStructure(
  roots: DepartmentNode[],
  users: readonly UserListItem[],
  query: string,
): StructureSearchResults {
  const trimmed = query.trim();
  if (!trimmed) return { departments: [], employees: [] };

  const allNodes = flattenDepartmentNodes(roots);
  const activeUsers = users.filter((user) => user.status === 'active');

  // Подбирает отделы и активных сотрудников по нормализованному запросу.
  const runSearch = (q: string): StructureSearchResults => ({
    departments: allNodes.filter((node) => node.name.toLowerCase().includes(q)),
    employees: activeUsers.filter(
      (user) =>
        user.displayName.toLowerCase().includes(q) ||
        (user.positionName ?? '').toLowerCase().includes(q),
    ),
  });

  const direct = runSearch(trimmed.toLowerCase());
  if (direct.departments.length > 0 || direct.employees.length > 0) return direct;

  const fallback = getLayoutFallbackQuery(trimmed);
  return fallback ? runSearch(fallback.toLowerCase()) : direct;
}
