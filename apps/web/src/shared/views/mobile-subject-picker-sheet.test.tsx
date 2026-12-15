// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  filtersStrings,
  Permission,
  ui,
  type ActorToken,
  type DepartmentNode,
  type Role,
  type UserListItem,
} from '@nodus/contracts';

const mocks = vi.hoisted(() => ({
  canSeeOrg: true,
  users: [] as UserListItem[],
  depts: [] as DepartmentNode[],
  roles: [] as Role[],
}));

vi.mock('../lib/use-mobile.js', () => ({ useIsMobile: () => true }));
vi.mock('../absences/absence-badge.js', () => ({
  AbsenceBadge: () => null,
  AbsenceStatusCompact: () => null,
}));
vi.mock('../auth-store.js', () => ({
  useAuthStore: (sel: (st: { user: { id: string; permissions: string[] } }) => unknown) =>
    sel({
      user: {
        id: 'u-me',
        permissions: mocks.canSeeOrg ? [Permission.DIRECTORY_READ] : [],
      },
    }),
}));
vi.mock('../api/users-list.js', () => ({
  useActiveUsersList: () => ({ data: { items: mocks.users } }),
}));
vi.mock('../api/departments-list.js', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../api/departments-list.js')>();
  return {
    ...orig,
    useDepartmentTreeManagement: () => ({ data: mocks.depts }),
  };
});
vi.mock('../api/roles.js', () => ({
  useRoles: () => ({ data: mocks.roles }),
}));

import { MobileSubjectPickerSheet } from './mobile-subject-picker-sheet.js';

/** Фикстуры сотрудников для проверки поиска и вкладок мобильного пикера. */
const USERS: UserListItem[] = [
  {
    id: '00000000-0000-0000-0000-000000000001',
    displayName: 'Иванов Иван',
    status: 'active',
    avatarUrl: null,
    positionName: 'Инженер',
    departmentName: 'ПТО',
    email: 'ivanov@example.com',
    managerId: null,
    departmentId: '00000000-0000-0000-0000-000000000101',
    positionId: null,
  },
  {
    id: '00000000-0000-0000-0000-000000000002',
    displayName: 'Сидорова Анна',
    status: 'active',
    avatarUrl: null,
    positionName: 'Архитектор',
    departmentName: 'АХО',
    email: 'sidorova@example.com',
    managerId: null,
    departmentId: null,
    positionId: null,
  },
];

/** Фикстура оргструктуры с руководителем и подотделом. */
const DEPTS: DepartmentNode[] = [
  {
    id: '00000000-0000-0000-0000-000000000101',
    name: 'Проектный отдел',
    kind: 'management',
    parentId: null,
    headId: '00000000-0000-0000-0000-000000000001',
    headName: 'Иванов Иван',
    deputyIds: [],
    deputies: [],
    sortOrder: 0,
    layoutColumn: null,
    isActive: true,
    memberCount: 1,
    children: [],
  },
];

/** Фикстура ролей организации. */
const ROLES: Role[] = [
  {
    id: '00000000-0000-0000-0000-000000000201',
    code: 'gip',
    name: 'ГИП',
    description: null,
    isSystem: false,
    permissions: [],
    memberCount: 2,
    departmentCount: 0,
    preview: [],
  },
];

describe('MobileSubjectPickerSheet (#1319)', () => {
  beforeEach(() => {
    localStorage.clear();
    mocks.canSeeOrg = true;
    mocks.users = USERS;
    mocks.depts = DEPTS;
    mocks.roles = ROLES;
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it('переключает все 4 вкладки и выбирает Я, сотрудника, отдел и роль', () => {
    const s = filtersStrings.subjectPicker;
    const onChange = vi.fn();
    const onClose = vi.fn();

    render(
      <MobileSubjectPickerSheet
        open
        title="Исполнитель"
        tokens={[]}
        onChange={onChange}
        onClose={onClose}
      />,
    );

    // Вкладка «Поиск и недавние»: выбор «Текущий пользователь (Я)»
    fireEvent.click(screen.getByRole('button', { name: s.currentUserMe }));
    expect(onChange).toHaveBeenCalledWith([{ kind: 'me' }], expect.any(Object));

    // Вкладка «Сотрудники»: выбор сотрудника
    fireEvent.click(screen.getByRole('tab', { name: s.tabs.people }));
    fireEvent.click(screen.getByRole('button', { name: /Сидорова Анна/ }));
    expect(onChange).toHaveBeenLastCalledWith(
      [{ kind: 'user', id: USERS[1]!.id }],
      expect.objectContaining({ [`user:${USERS[1]!.id}`]: 'Сидорова Анна' }),
    );

    // Вкладка «Структура»: выбор отдела
    fireEvent.click(screen.getByRole('tab', { name: s.tabs.structure }));
    fireEvent.click(screen.getByTitle(s.departmentOnly));
    expect(onChange).toHaveBeenLastCalledWith(
      [{ kind: 'department', id: DEPTS[0]!.id, includeSubdepartments: false }],
      expect.objectContaining({ [`dept:${DEPTS[0]!.id}`]: 'Проектный отдел' }),
    );

    // Вкладка «Роли»: выбор роли
    fireEvent.click(screen.getByRole('tab', { name: s.tabs.roles }));
    fireEvent.click(screen.getByRole('button', { name: 'ГИП' }));
    expect(onChange).toHaveBeenLastCalledWith(
      [{ kind: 'role', id: ROLES[0]!.id }],
      expect.objectContaining({ [`role:${ROLES[0]!.id}`]: 'ГИП' }),
    );
  });

  it('ищет по людям, отделам и ролям, показывает пустой результат и сбрасывает поиск', () => {
    const s = filtersStrings.subjectPicker;
    const onChange = vi.fn();

    render(
      <MobileSubjectPickerSheet
        open
        title="Исполнитель"
        tokens={[]}
        onChange={onChange}
        onClose={vi.fn()}
      />,
    );

    const searchInput = screen.getByPlaceholderText(s.searchPlaceholder);

    // Поиск сотрудника по должности
    fireEvent.change(searchInput, { target: { value: 'архитектор' } });
    fireEvent.click(screen.getByRole('button', { name: /Сидорова Анна/ }));
    expect(onChange).toHaveBeenCalledWith([{ kind: 'user', id: USERS[1]!.id }], expect.any(Object));

    // Поиск отдела (с подотделами)
    fireEvent.change(searchInput, { target: { value: 'Проектный' } });
    fireEvent.click(screen.getByRole('button', { name: 'Проектный отдел' }));
    expect(onChange).toHaveBeenLastCalledWith(
      [{ kind: 'department', id: DEPTS[0]!.id, includeSubdepartments: true }],
      expect.any(Object),
    );

    // Поиск роли
    fireEvent.change(searchInput, { target: { value: 'ГИП' } });
    fireEvent.click(screen.getByRole('button', { name: 'ГИП' }));
    expect(onChange).toHaveBeenLastCalledWith(
      [{ kind: 'role', id: ROLES[0]!.id }],
      expect.any(Object),
    );

    // Пустой результат поиска
    fireEvent.change(searchInput, { target: { value: 'несуществующий_запрос' } });
    expect(screen.getByText(s.emptySearch)).toBeTruthy();

    // Очистка строки поиска
    fireEvent.click(screen.getByRole('button', { name: ui.filters.reset }));
    expect((searchInput as HTMLInputElement).value).toBe('');
  });

  it('снимает выбранный чип, очищает выбор и закрывает лист по «Готово»', () => {
    const s = filtersStrings.subjectPicker;
    const tokens: ActorToken[] = [{ kind: 'me' }, { kind: 'user', id: USERS[0]!.id }];
    const onChange = vi.fn();
    const onClose = vi.fn();

    render(
      <MobileSubjectPickerSheet
        open
        title="Исполнитель"
        tokens={tokens}
        onChange={onChange}
        onClose={onClose}
      />,
    );

    // Снимаем чип «Иванов Иван» в верхней полосе выбранных субъектов
    fireEvent.click(screen.getByRole('button', { name: `${s.removeTokenAria} Иванов Иван` }));
    expect(onChange).toHaveBeenCalledWith([{ kind: 'me' }], expect.any(Object));

    // Кнопка «Очистить» сбрасывает весь набор токенов
    fireEvent.click(screen.getByRole('button', { name: s.clear }));
    expect(onChange).toHaveBeenLastCalledWith([], expect.any(Object));

    // Кнопка «Готово» закрывает вложенный лист
    fireEvent.click(screen.getByRole('button', { name: ui.mobile.sheet.filtersDone }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
