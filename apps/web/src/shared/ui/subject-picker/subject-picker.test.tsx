// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { filtersStrings, Permission, type ActorToken } from '@nodus/contracts';
import { TooltipProvider } from '@nodus/ui/components/tooltip';

import { useAuthStore } from '../../auth-store.js';
import { SubjectPicker } from './subject-picker-popover.js';
import { subjectPickerRecentKey } from '../../views/list-filters-storage.js';
import { loadRecentSubjects, pushRecentSubject } from './subject-recent.js';

const rolesSpy = vi.hoisted(() => vi.fn());

vi.mock('../../api/users-list.js', () => ({
  useUsersList: () => ({
    data: {
      items: [
        {
          id: '00000000-0000-4000-8000-000000000001',
          displayName: 'Иванов Иван',
          status: 'active',
          avatarUrl: null,
          positionName: 'ГИП',
          departmentId: '00000000-0000-4000-8000-0000000000d1',
          departmentName: 'Отдел АР',
        },
        {
          id: '00000000-0000-4000-8000-000000000009',
          displayName: 'Уволенный Олег',
          status: 'deactivated',
          avatarUrl: null,
          positionName: 'Архитектор',
          departmentId: '00000000-0000-4000-8000-0000000000d1',
          departmentName: 'Отдел АР',
        },
      ],
    },
  }),
}));

vi.mock('../../api/departments-list.js', () => ({
  useDepartmentTreeManagement: () => ({
    data: [
      {
        id: '00000000-0000-4000-8000-0000000000d1',
        name: 'Отдел АР',
        isActive: true,
        headId: '00000000-0000-4000-8000-000000000001',
        children: [],
      },
    ],
  }),
  flattenDepartments: (nodes: unknown[]) => nodes,
}));

vi.mock('../../api/roles.js', () => ({
  useRoles: (opts?: { enabled?: boolean }) => {
    rolesSpy(opts);
    return {
      data: [{ id: '00000000-0000-4000-8000-0000000000r1', name: 'ГИПы', code: 'gip' }],
    };
  },
}));

function renderPicker(tokens: ActorToken[], onChange: (next: ActorToken[]) => void) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <SubjectPicker
          tokens={tokens}
          ariaLabel="Ответственный"
          onChange={(next) => onChange(next)}
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  }
});

afterEach(() => {
  cleanup();
});

describe('SubjectPicker (#1319 / #1444)', () => {
  it('с правом DIRECTORY_READ показывает все 4 вертикальные вкладки и позволяет выбрать «Я»', () => {
    useAuthStore.setState({
      user: {
        id: 'u-1',
        email: 'a@b.by',
        displayName: 'Иванов Иван',
        permissions: [Permission.DIRECTORY_READ],
      } as never,
    });
    const onChange = vi.fn();
    renderPicker([], onChange);

    fireEvent.click(screen.getByRole('button', { name: 'Ответственный' }));

    const tabs = filtersStrings.subjectPicker.tabs;
    expect(screen.getByRole('tab', { name: tabs.recent })).toBeDefined();
    expect(screen.getByRole('tab', { name: tabs.people })).toBeDefined();
    expect(screen.getByRole('tab', { name: tabs.structure })).toBeDefined();
    expect(screen.getByRole('tab', { name: tabs.roles })).toBeDefined();

    fireEvent.click(screen.getByText(filtersStrings.subjectPicker.currentUserMe));
    expect(onChange).toHaveBeenCalledWith([{ kind: 'me' }]);
  });

  it('без права DIRECTORY_READ скрывает вкладки «Структура» и «Роли» (F-S1)', () => {
    useAuthStore.setState({
      user: {
        id: 'u-2',
        email: 'b@b.by',
        displayName: 'Петров Пётр',
        permissions: [],
      } as never,
    });
    renderPicker([], vi.fn());

    fireEvent.click(screen.getByRole('button', { name: 'Ответственный' }));

    const tabs = filtersStrings.subjectPicker.tabs;
    expect(screen.getByRole('tab', { name: tabs.recent })).toBeDefined();
    expect(screen.getByRole('tab', { name: tabs.people })).toBeDefined();
    expect(screen.queryByRole('tab', { name: tabs.structure })).toBeNull();
    expect(screen.queryByRole('tab', { name: tabs.roles })).toBeNull();
  });

  it('Backspace в пустом поиске удаляет последний выбранный токен (WAI-ARIA)', () => {
    useAuthStore.setState({
      user: { id: 'u-1', email: 'a@b.by', displayName: 'Иван', permissions: [] } as never,
    });
    const onChange = vi.fn();
    renderPicker([{ kind: 'me' }], onChange);

    fireEvent.click(screen.getByRole('button', { name: 'Ответственный' }));
    const search = screen.getByRole('combobox');
    fireEvent.keyDown(search, { key: 'Backspace' });
    expect(onChange).toHaveBeenCalledWith([]);
  });

  it('переключает 4 вкладки (недавние + Я, сотрудники, структура, роли) и сохраняет недавних', () => {
    useAuthStore.setState({
      user: {
        id: 'u-1',
        email: 'a@b.by',
        displayName: 'Иванов Иван',
        permissions: [Permission.DIRECTORY_READ],
      } as never,
    });
    const onChange = vi.fn();
    renderPicker([], onChange);
    fireEvent.click(screen.getByRole('button', { name: 'Ответственный' }));

    const tabs = filtersStrings.subjectPicker.tabs;
    // Вкладка «Сотрудники»: выбираем пользователя (это также добавит его в недавние).
    fireEvent.click(screen.getByRole('tab', { name: tabs.people }));
    fireEvent.click(screen.getByRole('button', { name: /Иванов Иван/ }));
    expect(onChange).toHaveBeenLastCalledWith([
      { kind: 'user', id: '00000000-0000-4000-8000-000000000001' },
    ]);

    // Вкладка «Недавние»: после выбора появляется заголовок «Недавние» и пункт «Я».
    fireEvent.click(screen.getByRole('tab', { name: tabs.recent }));
    expect(screen.getByText(filtersStrings.subjectPicker.recentHeading)).toBeDefined();
    expect(screen.getByText(filtersStrings.subjectPicker.currentUserMe)).toBeDefined();

    // Вкладка «Структура»: отображается дерево отделов и можно выбрать отдел.
    fireEvent.click(screen.getByRole('tab', { name: tabs.structure }));
    fireEvent.click(screen.getByTitle(filtersStrings.subjectPicker.departmentOnly));
    expect(onChange).toHaveBeenLastCalledWith([
      {
        kind: 'department',
        id: '00000000-0000-4000-8000-0000000000d1',
        includeSubdepartments: false,
      },
    ]);

    // Вкладка «Роли»: выбираем роль.
    fireEvent.click(screen.getByRole('tab', { name: tabs.roles }));
    fireEvent.click(screen.getByRole('button', { name: 'ГИПы' }));
    expect(onChange).toHaveBeenLastCalledWith([
      { kind: 'role', id: '00000000-0000-4000-8000-0000000000r1' },
    ]);
  });

  it('ищет по людям, отделам и ролям, а при отсутствии совпадений показывает пустое состояние', () => {
    useAuthStore.setState({
      user: {
        id: 'u-1',
        email: 'a@b.by',
        displayName: 'Иванов Иван',
        permissions: [Permission.DIRECTORY_READ],
      } as never,
    });
    const onChange = vi.fn();
    renderPicker([], onChange);
    fireEvent.click(screen.getByRole('button', { name: 'Ответственный' }));

    const search = screen.getByRole('combobox');
    // Поиск по имени сотрудника.
    fireEvent.change(search, { target: { value: 'Иванов' } });
    expect(screen.getByRole('button', { name: /Иванов Иван/ })).toBeDefined();

    // Поиск по названию отдела.
    fireEvent.change(search, { target: { value: 'Отдел АР' } });
    fireEvent.click(screen.getByRole('button', { name: 'Отдел АР' }));
    expect(onChange).toHaveBeenLastCalledWith([
      {
        kind: 'department',
        id: '00000000-0000-4000-8000-0000000000d1',
        includeSubdepartments: true,
      },
    ]);

    // Поиск по роли.
    fireEvent.change(search, { target: { value: 'ГИПы' } });
    fireEvent.click(screen.getByRole('button', { name: 'ГИПы' }));
    expect(onChange).toHaveBeenLastCalledWith([
      { kind: 'role', id: '00000000-0000-4000-8000-0000000000r1' },
    ]);

    // Несуществующий запрос показывает emptySearch.
    fireEvent.change(search, { target: { value: 'несуществующий_запрос_xyz' } });
    expect(screen.getByText(filtersStrings.subjectPicker.emptySearch)).toBeDefined();
  });

  it('вызывает useRoles с enabled = open && canSeeOrg, перечитывает недавних при открытии и скрывает org-токены без DIRECTORY_READ', () => {
    rolesSpy.mockClear();
    useAuthStore.setState({
      user: { id: 'u-1', email: 'a@b.by', displayName: 'Иван', permissions: [] } as never,
    });
    pushRecentSubject({
      token: { kind: 'role', id: '00000000-0000-4000-8000-0000000000r1' },
      label: 'ГИПы',
    });

    renderPicker([], vi.fn());
    expect(rolesSpy).toHaveBeenLastCalledWith({ enabled: false });

    // Добавляем user в LRU уже после монтирования — при открытии пикера он должен подгрузиться.
    pushRecentSubject({
      token: { kind: 'user', id: '00000000-0000-4000-8000-000000000001' },
      label: 'Иванов Иван',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ответственный' }));
    expect(rolesSpy).toHaveBeenLastCalledWith({ enabled: false });
    expect(screen.getByText('Иванов Иван')).toBeDefined();
    expect(screen.queryByText('ГИПы')).toBeNull();
  });

  it('с правом DIRECTORY_READ включает загрузку ролей и отделов до открытия поповера при наличии токенов', () => {
    rolesSpy.mockClear();
    useAuthStore.setState({
      user: {
        id: 'u-1',
        email: 'a@b.by',
        displayName: 'Иванов Иван',
        permissions: [Permission.DIRECTORY_READ],
      } as never,
    });

    renderPicker(
      [
        {
          kind: 'department',
          id: '00000000-0000-4000-8000-0000000000d1',
          includeSubdepartments: false,
        },
        { kind: 'role', id: '00000000-0000-4000-8000-0000000000r1' },
      ],
      vi.fn(),
    );

    expect(rolesSpy).toHaveBeenLastCalledWith({ enabled: true });
    expect(screen.getByRole('button', { name: 'Ответственный' }).textContent).toContain(
      'Выбрано: 2',
    );
  });

  it('loadRecentSubjects отбрасывает повреждённые записи из localStorage (W16-30)', () => {
    localStorage.setItem(
      subjectPickerRecentKey('u-1'),
      JSON.stringify([
        { token: { kind: 'broken' }, label: 'Мусор' },
        { token: { kind: 'user', id: '00000000-0000-4000-8000-000000000001' }, label: 'Иванов' },
      ]),
    );
    const items = loadRecentSubjects('u-1');
    expect(items).toEqual([
      { token: { kind: 'user', id: '00000000-0000-4000-8000-000000000001' }, label: 'Иванов' },
    ]);
  });

  it('скрывает уволенных во вкладках и недавних, но находит их при вводе фамилии в поиск (#1873)', () => {
    const DEACTIVATED_ID = '00000000-0000-4000-8000-000000000009';
    useAuthStore.setState({
      user: {
        id: 'u-1',
        email: 'a@b.by',
        displayName: 'Иванов Иван',
        permissions: [Permission.DIRECTORY_READ],
      } as never,
    });
    // Устаревшая запись уволенного в localStorage «Недавние» не должна отображаться.
    pushRecentSubject({
      token: { kind: 'user', id: DEACTIVATED_ID },
      label: 'Уволенный Олег',
    });

    const onChange = vi.fn();
    renderPicker([], onChange);
    fireEvent.click(screen.getByRole('button', { name: 'Ответственный' }));

    // В «Недавних» и во вкладке «Сотрудники» уволенного нет.
    expect(screen.queryByText('Уволенный Олег')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: filtersStrings.subjectPicker.tabs.people }));
    expect(screen.queryByText('Уволенный Олег')).toBeNull();

    // При вводе фамилии в поиск уволенный находится внизу в секции «Уволенные» с бейджем.
    const search = screen.getByRole('combobox');
    fireEvent.change(search, { target: { value: 'Уволенный' } });
    expect(screen.getByText(filtersStrings.subjectPicker.deactivatedHeading)).toBeDefined();
    expect(screen.getByText('Уволенный Олег')).toBeDefined();

    // Клик выбирает токен уволенного, но не записывает его повторно в «Недавние».
    fireEvent.click(screen.getByText('Уволенный Олег'));
    expect(onChange).toHaveBeenCalledWith([{ kind: 'user', id: DEACTIVATED_ID }]);
  });
});
