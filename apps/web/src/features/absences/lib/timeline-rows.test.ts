import { describe, expect, it } from 'vitest';
import type { Absence, UserListItem } from '@nodus/contracts';

import type { DepartmentOption } from '../../../shared/api/departments-list.js';
import {
  NO_DEPARTMENT_GROUP,
  buildSubjects,
  buildTimelineGroups,
  departmentScope,
} from './timeline-rows.js';
import { buildTimeline } from '../../../shared/ui/timeline/timeline-scale.js';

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

const build = (absences: Absence[]) =>
  buildTimelineGroups({
    subjects: buildSubjects(users, absences),
    departments,
    timeline: buildTimeline('month', '2026-12-10'),
    today: '2026-12-10',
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

  it('запись вне окна шкалы полосы не даёт, строка сотрудника остаётся', () => {
    const groups = build([
      absence('old', 'u4', { startDate: '2026-10-01', endDate: '2026-10-05' }),
    ]);
    const row = groups.find((group) => group.id === 'pr')?.rows[0];
    expect(row?.bars).toEqual([]);
    expect(row?.laneCount).toBe(1);
  });
});

describe('buildSubjects / departmentScope', () => {
  it('раскладывает записи окна по сотрудникам; чужие записи не теряют строк', () => {
    const subjects = buildSubjects(users, [
      absence('a', 'u1'),
      absence('b', 'u1'),
      absence('c', 'x'),
    ]);
    expect(subjects).toHaveLength(5);
    expect(subjects[0]?.absences.map((item) => item.id)).toEqual(['a', 'b']);
    expect(subjects[1]?.absences).toEqual([]);
  });

  it('подразделение включает вложенные', () => {
    expect([...departmentScope(departments, 'bim')]).toEqual(['bim', 'gr']);
    expect(departmentScope(departments, 'co').size).toBe(4);
    expect(departmentScope(departments, 'missing').size).toBe(0);
  });
});
