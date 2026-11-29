import type { Absence, AbsenceType, UserListItem } from '@nodus/contracts';

import type { DepartmentOption } from '../../../shared/api/departments-list.js';
import { assignLanes, clipBar, type TimelineBar } from './timeline-bars.js';
import type { Timeline } from './timeline-scale.js';

/** Полоса в строке сотрудника: запись, её место на шкале и дорожка. */
export interface RowBar {
  absence: Absence;
  bar: TimelineBar;
  lane: number;
}

export interface TimelineRow {
  user: UserListItem;
  bars: RowBar[];
  /** Сколько дорожек занимает строка (пересечения идут друг под другом). */
  laneCount: number;
}

/** Группа строк графика — подразделение. */
export interface TimelineGroup {
  id: string;
  name: string;
  rows: TimelineRow[];
}

export interface TimelineFilters {
  search: string;
  /** Подразделение вместе с вложенными; `null` — все. */
  departmentId: string | null;
  /** Причины; `null` — все. */
  types: ReadonlySet<AbsenceType> | null;
  /** Только сотрудники, у которых в периоде есть отсутствия. */
  onlyAbsent: boolean;
}

/** Группа сотрудников без подразделения — всегда последняя. */
export const NO_DEPARTMENT_GROUP = 'none';

/** Подразделение и все вложенные в него (список идёт сверху вниз по дереву). */
export function departmentScope(
  departments: readonly DepartmentOption[],
  departmentId: string,
): Set<string> {
  const scope = new Set<string>();
  const start = departments.findIndex((item) => item.id === departmentId);
  const root = departments[start];
  if (!root) return scope;
  scope.add(root.id);
  for (let index = start + 1; index < departments.length; index += 1) {
    const item = departments[index];
    if (!item || item.depth <= root.depth) break;
    scope.add(item.id);
  }
  return scope;
}

/**
 * Строки графика: сотрудники по подразделениям (порядок — как в оргструктуре,
 * внутри — по имени), у каждого — полосы отсутствий, попавшие в окно шкалы и
 * разложенные по дорожкам. Чистая функция: фильтры, шкала и данные — входом.
 */
export function buildTimelineGroups(input: {
  users: readonly UserListItem[];
  departments: readonly DepartmentOption[];
  absences: readonly Absence[];
  timeline: Timeline;
  today: string;
  filters: TimelineFilters;
  noDepartmentLabel: string;
}): TimelineGroup[] {
  const { users, departments, absences, timeline, today, filters } = input;
  const query = filters.search.trim().toLowerCase();
  const scope = filters.departmentId ? departmentScope(departments, filters.departmentId) : null;

  const byUser = new Map<string, Absence[]>();
  for (const absence of absences) {
    if (filters.types && !filters.types.has(absence.type)) continue;
    const list = byUser.get(absence.userId);
    if (list) list.push(absence);
    else byUser.set(absence.userId, [absence]);
  }

  const known = new Set(departments.map((item) => item.id));
  const rowsByGroup = new Map<string, TimelineRow[]>();
  for (const user of users) {
    if (query && !user.displayName.toLowerCase().includes(query)) continue;
    if (scope && !(user.departmentId && scope.has(user.departmentId))) continue;
    const clipped: { absence: Absence; bar: TimelineBar }[] = [];
    for (const absence of byUser.get(user.id) ?? []) {
      const bar = clipBar(absence, timeline, today);
      if (bar) clipped.push({ absence, bar });
    }
    if (filters.onlyAbsent && clipped.length === 0) continue;
    const { lanes, laneCount } = assignLanes(clipped.map((item) => item.bar));
    const row: TimelineRow = {
      user,
      bars: clipped.map((item, index) => ({ ...item, lane: lanes[index] ?? 0 })),
      laneCount,
    };
    const groupId =
      user.departmentId && known.has(user.departmentId) ? user.departmentId : NO_DEPARTMENT_GROUP;
    const rows = rowsByGroup.get(groupId);
    if (rows) rows.push(row);
    else rowsByGroup.set(groupId, [row]);
  }

  const byName = (a: TimelineRow, b: TimelineRow) =>
    a.user.displayName.localeCompare(b.user.displayName, 'ru');
  const groups: TimelineGroup[] = [];
  for (const department of departments) {
    const rows = rowsByGroup.get(department.id);
    if (rows) groups.push({ id: department.id, name: department.name, rows: rows.sort(byName) });
  }
  const orphans = rowsByGroup.get(NO_DEPARTMENT_GROUP);
  if (orphans) {
    groups.push({
      id: NO_DEPARTMENT_GROUP,
      name: input.noDepartmentLabel,
      rows: orphans.sort(byName),
    });
  }
  return groups;
}
