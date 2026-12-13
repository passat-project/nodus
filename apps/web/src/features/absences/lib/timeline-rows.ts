import type { Absence, UserListItem } from '@nodus/contracts';

import type { DepartmentOption } from '../../../shared/api/departments-list.js';
import {
  assignLanes,
  clipBar,
  type TimelineBar,
} from '../../../shared/ui/timeline/timeline-bars.js';
import type { Timeline } from '../../../shared/ui/timeline/timeline-scale.js';

/** Сотрудник и его отсутствия за окно графика — единица фильтрации и строка. */
export interface AbsenceSubject {
  user: UserListItem;
  absences: Absence[];
}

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

/** Сотрудники с их отсутствиями: все записи окна, разложенные по людям. */
export function buildSubjects(
  users: readonly UserListItem[],
  absences: readonly Absence[],
): AbsenceSubject[] {
  const byUser = new Map<string, Absence[]>();
  for (const absence of absences) {
    const list = byUser.get(absence.userId);
    if (list) list.push(absence);
    else byUser.set(absence.userId, [absence]);
  }
  return users.map((user) => ({ user, absences: byUser.get(user.id) ?? [] }));
}

/**
 * Строки графика: сотрудники по подразделениям (порядок — как в оргструктуре,
 * внутри — по имени), у каждого — полосы отсутствий, попавшие в окно шкалы и
 * разложенные по дорожкам. Чистая функция: кого показывать и какие записи
 * рисовать, решает вызывающий (фильтры строки инструментов).
 */
export function buildTimelineGroups(input: {
  subjects: readonly AbsenceSubject[];
  departments: readonly DepartmentOption[];
  timeline: Timeline;
  today: string;
  noDepartmentLabel: string;
}): TimelineGroup[] {
  const { subjects, departments, timeline, today } = input;
  const known = new Set(departments.map((item) => item.id));
  const rowsByGroup = new Map<string, TimelineRow[]>();
  for (const { user, absences } of subjects) {
    const clipped: { absence: Absence; bar: TimelineBar }[] = [];
    for (const absence of absences) {
      const bar = clipBar(absence, timeline, today);
      if (bar) clipped.push({ absence, bar });
    }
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
