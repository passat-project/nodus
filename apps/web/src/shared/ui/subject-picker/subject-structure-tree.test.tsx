// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  actorTokenKey,
  filtersStrings,
  type ActorToken,
  type DepartmentNode,
  type UserListItem,
} from '@nodus/contracts';

import { SubjectStructureTree } from './subject-structure-tree.js';

/** Создаёт тестовый узел дерева подразделений. */
function makeDept(patch: Partial<DepartmentNode> & { id: string; name: string }): DepartmentNode {
  return {
    kind: 'management',
    parentId: null,
    headId: null,
    headName: null,
    deputyIds: [],
    deputies: [],
    sortOrder: 0,
    layoutColumn: null,
    isActive: true,
    memberCount: 0,
    children: [],
    ...patch,
  };
}

/** Создаёт тестового сотрудника для дерева отделов. */
function makeUser(id: string, displayName: string, departmentId: string): UserListItem {
  return {
    id,
    email: `${id}@nodus.test`,
    displayName,
    role: 'employee',
    isActive: true,
    avatarUrl: null,
    positionId: null,
    positionName: null,
    departmentId,
    departmentName: 'Отдел',
  } as UserListItem;
}

const DEPT_1 = makeDept({
  id: '00000000-0000-4000-8000-0000000000d1',
  name: 'Отдел АР',
  headId: '00000000-0000-4000-8000-0000000000u1',
  children: [
    makeDept({
      id: '00000000-0000-4000-8000-000000000d11',
      name: 'Группа фасадов',
      parentId: '00000000-0000-4000-8000-0000000000d1',
    }),
  ],
});

const DEPT_2 = makeDept({
  id: '00000000-0000-4000-8000-0000000000d2',
  name: 'Отдел КР',
  headId: null,
});

const DEPT_3 = makeDept({
  id: '00000000-0000-4000-8000-0000000000d3',
  name: 'Отдел ОВ',
  headId: '00000000-0000-4000-8000-0000000000u3',
});

const DEPT_INACTIVE = makeDept({
  id: '00000000-0000-4000-8000-0000000000d4',
  name: 'Архивный отдел',
  isActive: false,
});

const USERS_BY_DEPT = new Map<string, readonly UserListItem[]>([
  [DEPT_1.id, [makeUser('00000000-0000-4000-8000-0000000000u1', 'Иванов Иван', DEPT_1.id)]],
  [DEPT_3.id, [makeUser('00000000-0000-4000-8000-0000000000u3', 'Сидоров Сидор', DEPT_3.id)]],
]);

afterEach(() => cleanup());

describe('SubjectStructureTree (#1319 / #1444)', () => {
  const s = filtersStrings.subjectPicker;

  it('раскрывает и сворачивает узел отдела кликом по строке и клавишами ArrowLeft/ArrowRight', () => {
    render(
      <SubjectStructureTree
        nodes={[DEPT_1, DEPT_2, DEPT_3, DEPT_INACTIVE]}
        usersByDept={USERS_BY_DEPT}
        selectedKeys={new Set()}
        onToggle={vi.fn()}
      />,
    );

    // Неактивный отдел не отображается.
    expect(screen.queryByText('Архивный отдел')).toBeNull();
    // Первые 2 узла раскрыты по умолчанию, 3-й (Отдел ОВ) свёрнут.
    expect(screen.getByText('Иванов Иван')).toBeDefined();
    expect(screen.getByText('Группа фасадов')).toBeDefined();
    expect(screen.queryByText('Сидоров Сидор')).toBeNull();

    // Клик по строке «Отдел ОВ» раскрывает сотрудника.
    const dept3Btn = screen.getByRole('button', { name: 'Отдел ОВ' });
    fireEvent.click(dept3Btn);
    expect(screen.getByText('Сидоров Сидор')).toBeDefined();

    // Повторный клик сворачивает обратно.
    fireEvent.click(dept3Btn);
    expect(screen.queryByText('Сидоров Сидор')).toBeNull();

    // Стрелка вправо раскрывает, стрелка влево сворачивает.
    fireEvent.keyDown(dept3Btn, { key: 'ArrowRight' });
    expect(screen.getByText('Сидоров Сидор')).toBeDefined();
    fireEvent.keyDown(dept3Btn, { key: 'ArrowLeft' });
    expect(screen.queryByText('Сидоров Сидор')).toBeNull();
  });

  it('выбирает и снимает «Руководитель», «Весь отдел», «Отдел с подотделами» и сотрудника', () => {
    const picked: ActorToken[] = [];
    const onToggle = vi.fn((tok: ActorToken) => {
      const k = actorTokenKey(tok);
      const idx = picked.findIndex((p) => actorTokenKey(p) === k);
      if (idx >= 0) picked.splice(idx, 1);
      else picked.push(tok);
    });

    const selectedKeys = new Set<string>([
      actorTokenKey({ kind: 'department_head', id: DEPT_1.id }),
      actorTokenKey({ kind: 'department', id: DEPT_1.id, includeSubdepartments: false }),
      actorTokenKey({ kind: 'department', id: DEPT_1.id, includeSubdepartments: true }),
      actorTokenKey({ kind: 'user', id: '00000000-0000-4000-8000-0000000000u1' }),
    ]);

    render(
      <SubjectStructureTree
        nodes={[DEPT_1, DEPT_2]}
        usersByDept={USERS_BY_DEPT}
        selectedKeys={selectedKeys}
        onToggle={onToggle}
      />,
    );

    // У DEPT_2 нет headId, поэтому кнопка «Руководитель отдела» только одна (у DEPT_1).
    const headBtns = screen.getAllByTitle(s.departmentHead);
    expect(headBtns).toHaveLength(1);
    fireEvent.click(headBtns[0]!);
    expect(onToggle).toHaveBeenLastCalledWith(
      { kind: 'department_head', id: DEPT_1.id },
      'Отдел АР',
    );

    // «Весь отдел» (includeSubdepartments: false).
    const deptOnlyBtns = screen.getAllByTitle(s.departmentOnly);
    fireEvent.click(deptOnlyBtns[0]!);
    expect(onToggle).toHaveBeenLastCalledWith(
      { kind: 'department', id: DEPT_1.id, includeSubdepartments: false },
      'Отдел АР',
    );

    // «Отдел и подотделы» (includeSubdepartments: true).
    const deptSubsBtns = screen.getAllByTitle(s.departmentWithSubs);
    fireEvent.click(deptSubsBtns[0]!);
    expect(onToggle).toHaveBeenLastCalledWith(
      { kind: 'department', id: DEPT_1.id, includeSubdepartments: true },
      'Отдел АР',
    );

    // Выбор и повторный клик по сотруднику внутри отдела.
    const userBtn = screen.getByRole('button', { name: /Иванов Иван/ });
    fireEvent.click(userBtn);
    expect(onToggle).toHaveBeenLastCalledWith(
      { kind: 'user', id: '00000000-0000-4000-8000-0000000000u1' },
      'Иванов Иван',
    );

    // Повторный клик по «Весь отдел» снимает токен из локального состояния (проверка toggle-контракта).
    fireEvent.click(deptOnlyBtns[0]!);
    expect(onToggle).toHaveBeenCalledTimes(5);
  });
});
