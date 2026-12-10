// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { Position, UserListItem } from '@nodus/contracts';
import { ErrorCode, ui } from '@nodus/contracts';

import { ApiError } from '../../../shared/api-client.js';
import { PositionsSettingsSection } from './positions-settings-section.js';

/**
 * Раздел «Должности» окна «Настройки сотрудников» (#1151): стандартная
 * DataTable — колонки «Должность»/«Сотрудников», поиск, «Добавить», меню
 * строки, переименование кликом по строке, удаление с переназначением.
 * Права: читают все, изменения — только `directory.manage`.
 */

const POSITIONS: Position[] = [
  { id: 'p-1', name: 'BIM-мастер', kind: 'management', sortOrder: 0 },
  { id: 'p-2', name: 'BIM-менеджер', kind: 'management', sortOrder: 1 },
  { id: 'p-3', name: 'Инженер', kind: 'management', sortOrder: 2 },
];

const mocks = vi.hoisted(() => ({
  state: {
    positions: [] as Position[],
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  },
  createAsync: vi.fn(),
  updateAsync: vi.fn(),
  deleteMutate: vi.fn(),
  reassignMutate: vi.fn(),
}));

vi.mock('../../../shared/api/positions.js', () => ({
  usePositions: () => ({
    data: mocks.state.positions,
    isLoading: mocks.state.isLoading,
    isError: mocks.state.isError,
    refetch: mocks.state.refetch,
  }),
}));
vi.mock('../api/directory-api.js', () => ({
  useCreatePosition: () => ({
    mutate: vi.fn(),
    mutateAsync: mocks.createAsync,
    isPending: false,
  }),
  useUpdatePosition: () => ({
    mutate: vi.fn(),
    mutateAsync: mocks.updateAsync,
    isPending: false,
  }),
  useDeletePosition: () => ({ mutate: mocks.deleteMutate, isPending: false }),
  useReassignPosition: () => ({ mutate: mocks.reassignMutate, isPending: false }),
}));

const person = (
  id: string,
  status: UserListItem['status'],
  overrides: Partial<UserListItem> = {},
): UserListItem => ({
  id,
  displayName: id,
  status,
  avatarUrl: null,
  positionName: null,
  departmentName: null,
  email: `${id}@test.local`,
  managerId: null,
  departmentId: null,
  positionId: null,
  ...overrides,
});

const users = [
  person('holder-1', 'active', { positionId: 'p-2' }),
  person('holder-2', 'active', { positionId: 'p-2' }),
  person('holder-3', 'active', { positionId: 'p-2' }),
  person('dismissed', 'deactivated', { positionId: 'p-2' }),
];

const mount = (canManage = true) =>
  render(<PositionsSettingsSection users={users} canManage={canManage} />);

function press(element: HTMLElement) {
  fireEvent.pointerDown(element, { button: 0, pointerType: 'mouse' });
  fireEvent.click(element);
}

function rowOf(name: string): HTMLElement {
  return screen.getByText(name).closest('[role="row"]') as HTMLElement;
}

async function openRowMenu(name: string) {
  press(within(rowOf(name)).getByRole('button', { name: ui.common.rowMenu }));
  await screen.findByRole('menuitem', { name: ui.employees.renamePosition });
}

beforeEach(() => {
  // DataTable листает широкие списки ResizeObserver-ом — jsdom его не даёт.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  mocks.state.positions = [...POSITIONS];
  mocks.state.isLoading = false;
  mocks.state.isError = false;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('раздел «Должности» (#1151)', () => {
  it('читателю — таблица с числом сотрудников, без действий', () => {
    mount(false);
    expect(screen.getByText('BIM-мастер')).toBeTruthy();
    // Уволенные считаются: отдельного архива должностей у них нет.
    expect(within(rowOf('BIM-менеджер')).getByText('4')).toBeTruthy();
    expect(within(rowOf('BIM-мастер')).getByText('0')).toBeTruthy();
    expect(screen.queryByRole('button', { name: ui.employees.positionAdd })).toBeNull();
    expect(screen.queryByRole('button', { name: ui.common.rowMenu })).toBeNull();
  });

  it('числовая колонка — фиксированная, цифры и шапка по центру', () => {
    mount();
    const cell = rowOf('BIM-менеджер').querySelector('[data-cell-field="holders"]') as HTMLElement;
    const header = document.querySelector('[data-header-field="holders"]') as HTMLElement;
    expect(cell.className).toContain('justify-center');
    expect(header.className).toContain('justify-center');
  });

  it('поиск фильтрует строки по названию', () => {
    mount();
    fireEvent.change(screen.getByPlaceholderText(ui.employees.positionSearch), {
      target: { value: 'мастер' },
    });
    expect(screen.getByText('BIM-мастер')).toBeTruthy();
    expect(screen.queryByText('BIM-менеджер')).toBeNull();
  });

  it('создание — в диалоге «Добавить», дубль не отправляется', async () => {
    mocks.createAsync.mockResolvedValue({});
    mount();
    const add = screen.getByRole('button', { name: ui.employees.positionAdd });
    // Без акцентной заливки: акцент в модуле — у «Пригласить».
    expect(add.dataset.variant).toBe('ghost');
    fireEvent.click(add);

    const input = screen.getByPlaceholderText(ui.employees.positionNamePlaceholder);
    fireEvent.change(input, { target: { value: '  bim-МАСТЕР ' } });
    fireEvent.click(screen.getByRole('button', { name: ui.common.create }));
    expect(screen.getByText(ui.employees.positionExists)).toBeTruthy();
    expect(mocks.createAsync).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: 'Новая должность' } });
    fireEvent.click(screen.getByRole('button', { name: ui.common.create }));
    expect(mocks.createAsync).toHaveBeenCalledWith({
      name: 'Новая должность',
      kind: 'management',
      sortOrder: 0,
    });
  });

  it('серверный дубль показывается в диалоге, а не системным тостом', async () => {
    mocks.createAsync.mockRejectedValue(
      new ApiError(ErrorCode.DIRECTORY_POSITION_EXISTS, 'exists', 409, { positionId: 'p-1' }),
    );
    mount();
    fireEvent.click(screen.getByRole('button', { name: ui.employees.positionAdd }));
    fireEvent.change(screen.getByPlaceholderText(ui.employees.positionNamePlaceholder), {
      target: { value: 'Свежая должность' },
    });
    fireEvent.click(screen.getByRole('button', { name: ui.common.create }));
    expect(await screen.findByText(ui.employees.positionExists)).toBeTruthy();
  });

  it('клик по строке открывает переименование', async () => {
    mocks.updateAsync.mockResolvedValue({});
    mount();
    fireEvent.click(screen.getByText('BIM-мастер'));
    expect(screen.getByRole('heading', { name: ui.employees.positionRenameTitle })).toBeTruthy();
    const input = screen.getByPlaceholderText(ui.employees.positionNamePlaceholder);
    expect((input as HTMLInputElement).value).toBe('BIM-мастер');

    fireEvent.change(input, { target: { value: 'BIM-ведущий' } });
    fireEvent.click(screen.getByRole('button', { name: ui.common.save }));
    expect(mocks.updateAsync).toHaveBeenCalledWith({ id: 'p-1', patch: { name: 'BIM-ведущий' } });
  });

  it('сохранение без изменения имени не считается дублем', async () => {
    mocks.updateAsync.mockResolvedValue({});
    mount();
    fireEvent.click(screen.getByText('BIM-мастер'));
    fireEvent.click(screen.getByRole('button', { name: ui.common.save }));
    expect(mocks.updateAsync).toHaveBeenCalledWith({ id: 'p-1', patch: { name: 'BIM-мастер' } });
    expect(screen.queryByText(ui.employees.positionExists)).toBeNull();
  });

  it('переименование доступно и из меню строки', async () => {
    mount();
    await openRowMenu('BIM-мастер');
    fireEvent.click(screen.getByRole('menuitem', { name: ui.employees.renamePosition }));
    expect(screen.getByRole('heading', { name: ui.employees.positionRenameTitle })).toBeTruthy();
  });

  it('удаление без сотрудников — сразу; с сотрудниками — переназначение', async () => {
    mount();
    await openRowMenu('BIM-мастер');
    fireEvent.click(screen.getByRole('menuitem', { name: ui.employees.positionDelete }));
    expect(mocks.deleteMutate).toHaveBeenCalledWith('p-1', expect.any(Object));

    await openRowMenu('BIM-менеджер');
    fireEvent.click(screen.getByRole('menuitem', { name: ui.employees.positionDelete }));
    expect(mocks.deleteMutate).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('heading', { name: ui.employees.positionReassignTitle })).toBeTruthy();
    expect(screen.getByText(`${ui.employees.positionReassignCount}: 4`)).toBeTruthy();
  });

  it('выбор цели: ввод фильтрует, Enter переводит на первую', async () => {
    mount();
    await openRowMenu('BIM-менеджер');
    fireEvent.click(screen.getByRole('menuitem', { name: ui.employees.positionDelete }));

    const field = screen.getByPlaceholderText(ui.employees.positionReassignSearch);
    fireEvent.change(field, { target: { value: 'инж' } });
    expect(screen.getByRole('option', { name: /Инженер/ })).toBeTruthy();
    expect(screen.queryByRole('option', { name: /BIM-мастер/ })).toBeNull();

    fireEvent.keyDown(field, { key: 'Enter' });
    fireEvent.click(screen.getByRole('button', { name: ui.employees.positionReassignAction }));
    expect(mocks.reassignMutate).toHaveBeenCalledWith(
      { id: 'p-2', targetId: 'p-3' },
      expect.any(Object),
    );
  });

  it('пустой справочник — подпись «Должностей пока нет»', () => {
    mocks.state.positions = [];
    mount();
    expect(screen.getByText(ui.employees.noPositions)).toBeTruthy();
  });

  it('ошибка загрузки — сообщение и «Повторить»', () => {
    mocks.state.isError = true;
    mount();
    expect(screen.getByText(ui.customFields.block.loadError)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.customFields.block.retry }));
    expect(mocks.state.refetch).toHaveBeenCalled();
  });
});
