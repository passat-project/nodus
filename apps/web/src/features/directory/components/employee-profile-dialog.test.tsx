// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CustomFieldDefinition, UserCard } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { useAuthStore } from '../../../shared/auth-store.js';
import { EmployeeProfileDialog } from './employee-profile-dialog.js';

/**
 * Окно профиля (#923): сотрудник видит структуру only-read и сохраняет
 * self-поля через `/me`; админ правит структуру карточкой. Шлём только
 * изменённые поля (детали патчей — unit `profile-draft.test.ts`).
 */

const ME = 'me-1';
const OTHER = 'user-2';

const hooks = vi.hoisted(() => ({
  updateSelf: { mutate: vi.fn(), isPending: false },
  updateUser: { mutate: vi.fn(), isPending: false },
}));

vi.mock('../api/directory-api.js', () => ({
  useUpdateMyProfile: () => hooks.updateSelf,
  useUpdateUser: () => hooks.updateUser,
  usePositions: () => ({
    data: [
      { id: 'pos-1', name: 'БИМ-менеджер', kind: 'management', sortOrder: 0 },
      { id: 'pos-2', name: 'ГИП', kind: 'management', sortOrder: 1 },
    ],
  }),
}));

vi.mock('../../../shared/api/departments-list.js', () => ({
  useDepartmentsList: () => [
    {
      id: 'dep-1',
      name: 'BIM-отдел',
      depth: 0,
      isActive: true,
      headId: null,
      deputyIds: [],
    },
  ],
}));

/** Реестр атрибутов сотрудников (#814): секция читает определения запросом. */
const customFieldsState = vi.hoisted(() => ({
  definitions: [] as CustomFieldDefinition[],
  isLoading: false,
  isError: false,
  refetch: vi.fn(),
}));

vi.mock('../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({
    data: customFieldsState.definitions,
    isLoading: customFieldsState.isLoading,
    isError: customFieldsState.isError,
    refetch: customFieldsState.refetch,
  }),
}));

const employeeField = (id: string, name: string): CustomFieldDefinition => ({
  id,
  number: 1,
  type: 'text',
  name,
  hint: null,
  settings: {},
  dictionary: null,
  defaultValue: null,
  defaultRefs: [],
  reportIndexed: false,
  isCompany: false,
  companyValue: null,
  bindings: {
    processTypeIds: [],
    projectTypeIds: [],
    nodeKindIds: [],
    registryIds: [],
    resourceTypeIds: [],
    employeeCard: true,
  },
  sortOrder: 0,
  createdAt: '2026-11-26T00:00:00.000Z',
  updatedAt: '2026-11-26T00:00:00.000Z',
});

const card = (overrides: Partial<UserCard> = {}): UserCard => ({
  id: OTHER,
  email: 'user@nodus.by',
  displayName: 'Иванов Иван',
  status: 'active',
  lastName: 'Иванов',
  firstName: 'Иван',
  middleName: null,
  managerId: 'boss-1',
  departmentId: 'dep-1',
  positionId: null,
  mobilePhone: null,
  city: null,
  officeLocation: null,
  isRemote: false,
  workRate: null,
  gender: null,
  birthDate: null,
  hiredAt: null,
  workdayStart: null,
  avatarUrl: null,
  roles: [],
  customFields: {},
  createdAt: '2026-09-24T09:00:00Z',
  updatedAt: '2026-09-24T09:00:00Z',
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  customFieldsState.definitions = [];
  customFieldsState.isLoading = false;
  customFieldsState.isError = false;
  useAuthStore.setState({
    user: { id: ME, email: 'me@nodus.by', displayName: 'Я', permissions: [] },
  });
});

afterEach(cleanup);

describe('EmployeeProfileDialog (#923)', () => {
  it('сотрудник: структура только для чтения, изменённый телефон уходит в /me', () => {
    render(
      <EmployeeProfileDialog
        open
        onOpenChange={vi.fn()}
        card={card({ id: ME })}
        users={[]}
        canManage={false}
      />,
    );
    // Подразделение — текст синим, без выпадающего списка.
    expect(screen.getByText('BIM-отдел')).not.toBeNull();
    expect(screen.queryByRole('combobox', { name: ui.employees.department })).toBeNull();

    fireEvent.change(screen.getByLabelText(ui.employees.fieldPhone), {
      target: { value: '+375291234567' },
    });
    fireEvent.click(screen.getByRole('button', { name: ui.common.save }));

    expect(hooks.updateSelf.mutate).toHaveBeenCalledWith({
      body: { mobilePhone: '+375291234567' },
      customFieldRefs: [],
    });
    expect(hooks.updateUser.mutate).not.toHaveBeenCalled();
  });

  it('админ: подразделение правится списком', () => {
    render(
      <EmployeeProfileDialog open onOpenChange={vi.fn()} card={card()} users={[]} canManage />,
    );
    expect(screen.getByRole('combobox', { name: ui.employees.department })).not.toBeNull();
  });

  it('без имени сохранить нельзя', () => {
    render(
      <EmployeeProfileDialog
        open
        onOpenChange={vi.fn()}
        card={card({ id: ME })}
        users={[]}
        canManage={false}
      />,
    );
    fireEvent.change(screen.getByLabelText(ui.employees.fieldFirstName), {
      target: { value: '   ' },
    });
    expect(
      (screen.getByRole('button', { name: ui.common.save }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('фокус открытия — в «Фамилию» в конце, без выделения (#923)', async () => {
    render(
      <EmployeeProfileDialog
        open
        onOpenChange={vi.fn()}
        card={card({ id: ME, lastName: 'Иванов' })}
        users={[]}
        canManage={false}
      />,
    );
    const input = screen.getByLabelText(ui.employees.fieldLastName) as HTMLInputElement;
    // Каретка ставится следующим кадром (rAF) — как в окне подразделения.
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(input.selectionStart).toBe('Иванов'.length);
    expect(input.selectionEnd).toBe('Иванов'.length);
  });

  it('подразделения — плоский список: дерево без отступов уровней (#923)', () => {
    render(
      <EmployeeProfileDialog open onOpenChange={vi.fn()} card={card()} users={[]} canManage />,
    );
    const trigger = screen.getByRole('combobox', { name: ui.employees.department });
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const option = screen.getByRole('option', { name: 'BIM-отдел' });
    // Уровни дерева списку не рисуются — отступа по глубине нет.
    expect(option.getAttribute('style') ?? '').not.toContain('padding-left');
  });

  it('«Должность» — тот же комбобокс с поиском, выбранное значение в поле (#981)', () => {
    render(
      <EmployeeProfileDialog open onOpenChange={vi.fn()} card={card()} users={[]} canManage />,
    );
    const position = screen.getByRole('combobox', { name: ui.employees.position });
    fireEvent.click(position);
    fireEvent.change(position, { target: { value: 'гип' } });

    expect(screen.queryByRole('option', { name: 'БИМ-менеджер' })).toBeNull();
    fireEvent.click(screen.getByRole('option', { name: 'ГИП' }));
    expect((position as HTMLInputElement).value).toBe('ГИП');

    fireEvent.click(
      within(position.parentElement as HTMLElement).getByRole('button', {
        name: ui.employees.clearSelection,
      }),
    );
    expect((position as HTMLInputElement).value).toBe('');
  });

  it('секции: Личные данные → Контакты → Структура → Работа (#981)', () => {
    render(
      <EmployeeProfileDialog open onOpenChange={vi.fn()} card={card()} users={[]} canManage />,
    );
    const headings = screen.getAllByRole('heading', { level: 3 }).map((node) => node.textContent);
    expect(headings).toEqual([
      ui.employees.sectionPersonal,
      ui.employees.sectionContacts,
      ui.employees.sectionStructure,
      ui.employees.sectionWork,
    ]);
  });

  it('админ заполняет кастомный атрибут — в патч уходит только изменённый ключ (#814)', () => {
    customFieldsState.definitions = [employeeField('cf-1', 'Юридическая должность')];
    render(
      <EmployeeProfileDialog open onOpenChange={vi.fn()} card={card()} users={[]} canManage />,
    );
    const input = screen.getByLabelText('Юридическая должность');
    fireEvent.change(input, { target: { value: 'Ведущий юрист' } });
    fireEvent.blur(input);
    fireEvent.click(screen.getByRole('button', { name: ui.common.save }));

    expect(hooks.updateUser.mutate).toHaveBeenCalledWith({
      body: { customFields: { 'cf-1': 'Ведущий юрист' } },
      customFieldRefs: [],
    });
  });

  it('очистка кастомного атрибута уходит как null (#814)', () => {
    customFieldsState.definitions = [employeeField('cf-1', 'Юридическая должность')];
    render(
      <EmployeeProfileDialog
        open
        onOpenChange={vi.fn()}
        card={card({ customFields: { 'cf-1': 'Ведущий юрист' } })}
        users={[]}
        canManage
      />,
    );
    const input = screen.getByLabelText('Юридическая должность');
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.blur(input);
    fireEvent.click(screen.getByRole('button', { name: ui.common.save }));

    expect(hooks.updateUser.mutate).toHaveBeenCalledWith({
      body: { customFields: { 'cf-1': null } },
      customFieldRefs: [],
    });
  });

  it('сотрудник правит СВОЁ значение атрибута — патч уходит в /me (#814)', () => {
    customFieldsState.definitions = [employeeField('cf-1', 'Юридическая должность')];
    render(
      <EmployeeProfileDialog
        open
        onOpenChange={vi.fn()}
        card={card({ id: ME, customFields: { 'cf-1': 'Ведущий юрист' } })}
        users={[]}
        canManage={false}
      />,
    );
    const input = screen.getByRole('textbox', { name: 'Юридическая должность' });
    fireEvent.change(input, { target: { value: 'Главный юрист' } });
    fireEvent.blur(input);
    fireEvent.click(screen.getByRole('button', { name: ui.common.save }));

    expect(hooks.updateSelf.mutate).toHaveBeenCalledWith({
      body: { customFields: { 'cf-1': 'Главный юрист' } },
      customFieldRefs: [],
    });
    expect(hooks.updateUser.mutate).not.toHaveBeenCalled();
  });

  it('чужая карточка без directory.manage: атрибуты только для чтения (#814)', () => {
    customFieldsState.definitions = [employeeField('cf-1', 'Юридическая должность')];
    render(
      <EmployeeProfileDialog
        open
        onOpenChange={vi.fn()}
        card={card({ id: OTHER, customFields: { 'cf-1': 'Ведущий юрист' } })}
        users={[]}
        canManage={false}
      />,
    );
    expect(screen.queryByRole('textbox', { name: 'Юридическая должность' })).toBeNull();
    expect(screen.getByText('Ведущий юрист')).not.toBeNull();
  });

  it('состояния секции: загрузка и ошибка реестра не теряют окно (#814)', () => {
    customFieldsState.isLoading = true;
    const { unmount } = render(
      <EmployeeProfileDialog open onOpenChange={vi.fn()} card={card()} users={[]} canManage />,
    );
    expect(screen.getByText(ui.employees.customAttributes)).not.toBeNull();
    unmount();

    customFieldsState.isLoading = false;
    customFieldsState.isError = true;
    render(
      <EmployeeProfileDialog open onOpenChange={vi.fn()} card={card()} users={[]} canManage />,
    );
    expect(screen.getByText(ui.customFields.block.loadError)).not.toBeNull();
    expect(screen.getByRole('button', { name: ui.customFields.block.retry })).not.toBeNull();
  });
});
