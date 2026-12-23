// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DepartmentNode, Role, UserListItem } from '@nodus/contracts';
import { Permission, ui } from '@nodus/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

import { useAuthStore } from '../auth-store.js';
import { RoleMembersPopover } from './role-members-popover.js';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock('../api-client.js', () => ({ api: vi.fn(), ApiError: Error }));

/**
 * Поповер «Состав роли» (#1632, #1639):
 * - выбранные сотрудники и подразделения всегда в самом верху списка;
 * - подгружается полный справочник активных сотрудников со всех страниц (>30);
 * - поиск сохраняет приоритет выбранных;
 * - оптимистичное переключение сразу переносит строку между группами;
 * - состав «Администратора» недоступен для правки не-администратору.
 */

const ROLE: Role = {
  id: 'role-head',
  code: 'head',
  name: 'Руководитель',
  description: null,
  isSystem: false,
  permissions: [Permission.DIRECTORY_READ],
  memberCount: 2,
  departmentCount: 1,
  preview: [],
};

const ADMIN_ROLE: Role = {
  id: 'role-admin',
  code: 'admin',
  name: 'Администратор',
  description: null,
  isSystem: true,
  permissions: Object.values(Permission),
  memberCount: 1,
  departmentCount: 0,
  preview: [],
};

/** Собирает фикстуру активного сотрудника для поповера состава роли. */
function makeUser(idx: number, overrides: Partial<UserListItem> = {}): UserListItem {
  const padded = String(idx).padStart(3, '0');
  return {
    id: `u-${padded}`,
    email: `user${padded}@nodus.by`,
    displayName: `Сотрудник ${padded} Тестовый`,
    status: 'active',
    departmentId: null,
    departmentName: null,
    positionId: null,
    positionName: `Должность ${padded}`,
    managerId: null,
    avatarUrl: null,
    ...overrides,
  };
}

/** Дерево подразделений для проверки сортировки выбранных отделов сверху. */
const DEPARTMENTS: DepartmentNode[] = [
  {
    id: 'dep-1',
    name: 'Архитектурный отдел',
    kind: 'management',
    parentId: null,
    headId: null,
    headName: null,
    deputyIds: [],
    deputies: [],
    memberCount: 5,
    sortOrder: 0,
    layoutColumn: null,
    isActive: true,
    children: [
      {
        id: 'dep-2',
        name: 'Бюро расчётов',
        kind: 'management',
        parentId: 'dep-1',
        headId: null,
        headName: null,
        deputyIds: [],
        deputies: [],
        memberCount: 2,
        sortOrder: 0,
        layoutColumn: null,
        isActive: true,
        children: [],
      },
    ],
  },
];

async function renderPopover(options: {
  role?: Role;
  canManage?: boolean;
  permissions?: Permission[];
  usersPage1?: UserListItem[];
  usersPage2?: UserListItem[];
  memberUsers?: { id: string; displayName: string; avatarUrl: string | null }[];
  memberDepartments?: { id: string; name: string }[];
}) {
  useAuthStore.setState({
    status: 'authenticated',
    user: {
      id: 'me-1',
      email: 'admin@nodus.by',
      displayName: 'Администратор',
      permissions: options.permissions ?? [Permission.CORE_ADMIN, Permission.ROLE_MANAGE],
    },
  });
  const { api } = await import('../api-client.js');
  const page1 = options.usersPage1 ?? [];
  const page2 = options.usersPage2 ?? [];
  const role = options.role ?? ROLE;
  let memberUsers = [...(options.memberUsers ?? [])];
  const memberDepartments = [...(options.memberDepartments ?? [])];
  vi.mocked(api).mockImplementation(async (path, init) => {
    const url = String(path);
    const method = (init as { method?: string } | undefined)?.method ?? 'GET';
    if (url.startsWith('/directory/users')) {
      if (url.includes('cursor=p2')) return { items: page2, nextCursor: null };
      return { items: page1, nextCursor: page2.length > 0 ? 'p2' : null };
    }
    if (url.includes(`/directory/roles/${role.id}/members/users/`)) {
      const uid = url.split('/').pop()!;
      if (method === 'DELETE') memberUsers = memberUsers.filter((u) => u.id !== uid);
      return role;
    }
    if (url.includes(`/directory/roles/${role.id}/members/departments/`)) return role;
    if (url === `/directory/roles/${role.id}/members`) {
      return {
        users: memberUsers,
        departments: memberDepartments,
      };
    }
    if (url.startsWith('/directory/departments')) return DEPARTMENTS;
    return role;
  });

  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  render(<RoleMembersPopover role={role} canManage={options.canManage ?? true} />, { wrapper });
  fireEvent.click(screen.getByRole('button', { name: `${ui.access.membersAdd}: ${role.name}` }));
  return { api: vi.mocked(api) };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(cleanup);

describe('RoleMembersPopover (#1632, #1639)', () => {
  it('выбранные сотрудники в самом верху списка, загружаются все страницы (>30 человек)', async () => {
    const page1 = Array.from({ length: 35 }, (_, i) => makeUser(i + 1));
    const page2 = [
      makeUser(36, { id: 'u-last', displayName: 'Яковлев Яков Яковлевич' }),
      makeUser(37, { id: 'u-mid', displayName: 'Медведев Максим' }),
    ];

    await renderPopover({
      usersPage1: page1,
      usersPage2: page2,
      memberUsers: [{ id: 'u-last', displayName: 'Яковлев Яков Яковлевич', avatarUrl: null }],
    });

    await waitFor(() => expect(screen.getAllByRole('checkbox')).toHaveLength(37));
    const checkboxes = screen.getAllByRole('checkbox');
    // Первый элемент — выбранный Яковлев со второй страницы (поднят в самый верх).
    expect(checkboxes[0]?.getAttribute('aria-label')).toBe('Яковлев Яков');
    expect(checkboxes[0]?.getAttribute('aria-checked')).toBe('true');
    // Второй элемент — первый невыбранный из общего списка.
    expect(checkboxes[1]?.getAttribute('aria-label')).toBe('Сотрудник 001 Тестовый');
    expect(checkboxes[1]?.getAttribute('aria-checked')).toBe('false');
  });

  it('поиск фильтрует список, сохраняя выбранных первыми, а снятие флажка сразу опускает строку вниз', async () => {
    const users = [
      makeUser(1, { id: 'u-1', displayName: 'Антонов Антон' }),
      makeUser(2, { id: 'u-2', displayName: 'Яковлев Антон' }),
      makeUser(3, { id: 'u-3', displayName: 'Петров Пётр' }),
    ];

    await renderPopover({
      usersPage1: users,
      memberUsers: [{ id: 'u-2', displayName: 'Яковлев Антон', avatarUrl: null }],
    });

    await waitFor(() => expect(screen.getAllByRole('checkbox')).toHaveLength(3));
    const input = screen.getByRole('textbox', { name: ui.access.searchPlaceholder });
    fireEvent.change(input, { target: { value: 'Антон' } });

    const filtered = screen.getAllByRole('checkbox');
    expect(filtered.map((cb) => cb.getAttribute('aria-label'))).toEqual([
      'Яковлев Антон',
      'Антонов Антон',
    ]);

    // Снимаем флажок с Яковлева — оптимистично уходит из верхней группы под Антонова.
    fireEvent.click(filtered[0]!);
    await waitFor(() => {
      const after = screen.getAllByRole('checkbox');
      expect(after.map((cb) => cb.getAttribute('aria-label'))).toEqual([
        'Антонов Антон',
        'Яковлев Антон',
      ]);
      expect(after[1]?.getAttribute('aria-checked')).toBe('false');
    });
  });

  it('вкладка «Подразделения»: отмеченное подразделение поднимается в самый верх', async () => {
    await renderPopover({
      usersPage1: [makeUser(1)],
      memberDepartments: [{ id: 'dep-2', name: 'Бюро расчётов' }],
    });

    fireEvent.click(await screen.findByText(ui.access.tabDepartments));
    await waitFor(() => expect(screen.getAllByRole('checkbox')).toHaveLength(2));
    const checkboxes = screen.getAllByRole('checkbox');
    expect(checkboxes.map((cb) => cb.getAttribute('aria-label'))).toEqual([
      'Бюро расчётов',
      'Архитектурный отдел',
    ]);
    expect(checkboxes[0]?.getAttribute('aria-checked')).toBe('true');
  });

  it('поиск сотрудников и подразделений поддерживает автосмену раскладки (#1807)', async () => {
    const users = [
      makeUser(1, { id: 'u-1', displayName: 'Антонов Антон' }),
      makeUser(2, { id: 'u-2', displayName: 'Яковлев Антон' }),
      makeUser(3, { id: 'u-3', displayName: 'Петров Пётр' }),
    ];

    await renderPopover({
      usersPage1: users,
      memberUsers: [{ id: 'u-2', displayName: 'Яковлев Антон', avatarUrl: null }],
    });

    await waitFor(() => expect(screen.getAllByRole('checkbox')).toHaveLength(3));
    const input = screen.getByRole('textbox', { name: ui.access.searchPlaceholder });
    // 'fynjy' в QWERTY = 'антон' в ЙЦУКЕН.
    fireEvent.change(input, { target: { value: 'fynjy' } });

    expect(screen.getAllByRole('checkbox').map((cb) => cb.getAttribute('aria-label'))).toEqual([
      'Яковлев Антон',
      'Антонов Антон',
    ]);

    fireEvent.click(await screen.findByText(ui.access.tabDepartments));
    await waitFor(() => expect(screen.getAllByRole('checkbox')).toHaveLength(2));
    // 'fh[bn' в QWERTY = 'архит' в ЙЦУКЕН.
    fireEvent.change(screen.getByRole('textbox', { name: ui.access.searchPlaceholder }), {
      target: { value: 'fh[bn' },
    });
    expect(screen.getAllByRole('checkbox').map((cb) => cb.getAttribute('aria-label'))).toEqual([
      'Архитектурный отдел',
    ]);
  });

  it('состав роли «Администратор» недоступен для правки сотруднику без core.admin (#1639)', async () => {
    await renderPopover({
      role: ADMIN_ROLE,
      permissions: [Permission.ROLE_MANAGE],
      usersPage1: [makeUser(1, { id: 'u-admin', displayName: 'Главный Админ' })],
      memberUsers: [{ id: 'u-admin', displayName: 'Главный Админ', avatarUrl: null }],
    });

    await waitFor(() => expect(screen.getAllByRole('checkbox')).toHaveLength(1));
    expect(screen.getAllByRole('checkbox')[0]).toHaveProperty('disabled', true);
  });

  it('показывает ошибку загрузки с кнопкой «Повторить» и дизейблит строку во время запроса', async () => {
    useAuthStore.setState({
      status: 'authenticated',
      user: {
        id: 'me-1',
        email: 'admin@nodus.by',
        displayName: 'Администратор',
        permissions: [Permission.CORE_ADMIN, Permission.ROLE_MANAGE],
      },
    });
    const { api } = await import('../api-client.js');
    let failMembers = true;
    let resolveToggle!: (value: Role) => void;
    vi.mocked(api).mockImplementation(async (path, init) => {
      const url = String(path);
      const method = (init as { method?: string } | undefined)?.method ?? 'GET';
      if (url === `/directory/roles/${ROLE.id}/members`) {
        if (failMembers) throw new Error('network');
        return { users: [], departments: [] };
      }
      if (url.startsWith('/directory/users')) {
        return {
          items: [makeUser(1, { id: 'u-1', displayName: 'Антонов Антон' })],
          nextCursor: null,
        };
      }
      if (url.startsWith('/directory/departments')) return DEPARTMENTS;
      if (url.includes(`/directory/roles/${ROLE.id}/members/users/`) && method === 'PUT') {
        return new Promise<Role>((resolve) => {
          resolveToggle = resolve;
        });
      }
      return ROLE;
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <RoleMembersPopover role={ROLE} canManage />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: `${ui.access.membersAdd}: ${ROLE.name}` }));

    expect(await screen.findByText(ui.common.loadError)).toBeTruthy();
    failMembers = false;
    fireEvent.click(screen.getByRole('button', { name: ui.access.retry }));

    const checkbox = await screen.findByRole('checkbox', { name: 'Антонов Антон' });
    fireEvent.click(checkbox);
    await waitFor(() =>
      expect(screen.getByRole('checkbox', { name: 'Антонов Антон' })).toHaveProperty(
        'disabled',
        true,
      ),
    );
    resolveToggle(ROLE);
    await waitFor(() =>
      expect(screen.getByRole('checkbox', { name: 'Антонов Антон' })).toHaveProperty(
        'disabled',
        false,
      ),
    );
  });
});
