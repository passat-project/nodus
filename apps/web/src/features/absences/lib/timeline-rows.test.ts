import { describe, expect, it } from 'vitest';
import type { Absence, UserListItem } from '@nodus/contracts';

import type { DepartmentOption } from '../../../shared/api/departments-list.js';
import {
  NO_DEPARTMENT_GROUP,
  buildTimelineGroups,
  departmentScope,
  type TimelineFilters,
} from './timeline-rows.js';
import { buildTimeline } from './timeline-scale.js';

const dept = (id: string, name: string, depth: number): DepartmentOption => ({
  id,
  name,
  depth,
  isActive: true,
  headId: null,
  deputyIds: [],
});

const departments = [
  dept('co', 'Компания', 0),
  dept('bim', 'BIM-отдел', 1),
  dept('gr', 'Группа', 2),
  dept('pr', 'Проектное', 1),
];

const user = (id: string, displayName: string, departmentId: string | null): UserListItem =>
  ({ id, displayName, departmentId, status: 'active', avatarUrl: null }) as UserListItem;

const users = [
  user('u1', 'Яна Белая', 'bim'),
  user('u2', 'Анна Белая', 'bim'),
  user('u3', 'Олег Серый', 'gr'),
  user('u4', 'Иван Чёрный', 'pr'),
  user('u5', 'Без Отдела', null),
];

const absence = (id: string, userId: string, patch: Partial<Absence> = {}): Absence =>
  ({
    id,
    userId,
    type: 'vacation',
    status: 'confirmed',
    startDate: '2026-12-01',
    endDate: '2026-12-14',
    ...patch,
  }) as Absence;

const filters = (patch: Partial<TimelineFilters> = {}): TimelineFilters => ({
  search: '',
  departmentId: null,
  types: null,
  onlyAbsent: false,
  ...patch,
});

const build = (absences: Absence[], patch: Partial<TimelineFilters> = {}) =>
  buildTimelineGroups({
    users,
    departments,
    absences,
    timeline: buildTimeline('month', '2026-12-10'),
    today: '2026-12-10',
    filters: filters(patch),
    noDepartmentLabel: 'Без подразделения',
  });

describe('buildTimelineGroups (#1097)', () => {
  it('группы — в порядке оргструктуры, сотрудники — по имени, без подразделения — в конце', () => {
    const groups = build([]);
    expect(groups.map((group) => group.id)).toEqual(['bim', 'gr', 'pr', NO_DEPARTMENT_GROUP]);
    expect(groups[0]?.rows.map((row) => row.user.displayName)).toEqual(['Анна Белая', 'Яна Белая']);
    expect(groups.at(-1)?.name).toBe('Без подразделения');
  });

  it('больничный поверх отпуска — две дорожки в строке', () => {
    const groups = build([
      absence('vac', 'u1'),
      absence('sick', 'u1', { type: 'sick', startDate: '2026-12-05', endDate: '2026-12-07' }),
    ]);
    const row = groups[0]?.rows.find((item) => item.user.id === 'u1');
    expect(row?.laneCount).toBe(2);
    expect(row?.bars.map((item) => [item.absence.id, item.lane])).toEqual([
      ['vac', 0],
      ['sick', 1],
    ]);
  });

  it('фильтр подразделения включает вложенные; поиск — по имени', () => {
    expect(build([], { departmentId: 'bim' }).map((group) => group.id)).toEqual(['bim', 'gr']);
    expect(departmentScope(departments, 'co').size).toBe(4);
    const found = build([], { search: 'серый' });
    expect(found.flatMap((group) => group.rows.map((row) => row.user.id))).toEqual(['u3']);
  });

  it('фильтр причин и «только с отсутствиями»', () => {
    const data = [absence('vac', 'u1'), absence('trip', 'u4', { type: 'business_trip' })];
    const onlyTrips = build(data, { types: new Set(['business_trip']), onlyAbsent: true });
    expect(onlyTrips.flatMap((group) => group.rows.map((row) => row.user.id))).toEqual(['u4']);
    // Отсутствие вне окна шкалы строку «с отсутствиями» не создаёт.
    const outside = build(
      [absence('old', 'u2', { startDate: '2026-10-01', endDate: '2026-10-05' })],
      {
        onlyAbsent: true,
      },
    );
    expect(outside).toEqual([]);
  });
});
