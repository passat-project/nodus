// @vitest-environment jsdom
import {
  DEFAULT_RESOURCE_TYPE_ACCESS,
  ui,
  type Resource,
  type ResourceType,
} from '@nodus/contracts';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ResourcesMockStore } from '../../api/mocks/resources-mock-store.js';

const mockUpdate = vi.fn();
const mockArchive = vi.fn();
const mockRestore = vi.fn();
const mockCreate = vi.fn();
const mockUseTypes = vi.fn();
const mockUseResources = vi.fn();

vi.mock('../../../../shared/calendar/calendar-api.js', () => ({
  useResourceTypes: (...args: unknown[]) => mockUseTypes(...args),
  useResources: (...args: unknown[]) => mockUseResources(...args),
  useUpdateResourceType: () => ({ mutateAsync: mockUpdate, isPending: false }),
  useArchiveResourceType: () => ({ mutateAsync: mockArchive, isPending: false }),
  useRestoreResourceType: () => ({ mutateAsync: mockRestore, isPending: false }),
  useCreateResourceType: () => ({ mutateAsync: mockCreate, isPending: false }),
  useCreateResource: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateResource: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useArchiveResource: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock('../../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({ data: [] }),
}));

vi.mock('../../../../shared/api/roles.js', () => ({
  useRoles: () => ({ data: [{ id: 'role-1', name: 'АХО' }] }),
}));

vi.mock('../../../../shared/api/departments-list.js', () => ({
  useDepartmentsList: () => [{ id: 'dep-1', name: 'Отдел ПТО' }],
}));

vi.mock('../../../../shared/api/users-list.js', () => ({
  useActiveUsersList: () => ({
    data: { items: [{ id: 'u-1', displayName: 'Иванов Иван' }] },
  }),
}));

vi.mock('../../../../shared/ui/people-picker.js', () => ({
  PeoplePicker: ({
    children,
    onToggle,
  }: {
    children: ReactNode;
    onToggle: (id: string) => void;
  }) => (
    <div onClick={() => onToggle('u-1')} data-testid="people-picker-stub">
      {children}
    </div>
  ),
}));

vi.mock('../../../../shared/forms/builder/builder-canvas.js', () => ({
  BuilderCanvas: () => <div data-testid="builder-canvas-stub" />,
}));

vi.mock('../../../../shared/forms/builder/builder-side.js', () => ({
  BuilderTray: () => <div data-testid="builder-tray-stub" />,
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { ResourceTypesTab } from './resource-types-tab.js';

/** Создаёт набор типов (живые + один архивный) и ресурсов на основе ResourcesMockStore. */
function makeFixture(): { types: ResourceType[]; resources: Resource[] } {
  const store = new ResourcesMockStore();
  const actor = { id: '1', displayName: 'Админ', canManageAll: true, canManageWorkflow: true };
  const active = store.listTypes(actor);
  const archived: ResourceType = {
    ...active[0]!,
    id: '47000000-0000-4000-8000-000000000099',
    code: 'archived_stands',
    name: 'Архивные стенды',
    archivedAt: '2026-12-01T10:00:00.000Z',
    resourcesCount: 0,
    access: DEFAULT_RESOURCE_TYPE_ACCESS,
  };
  return { types: [...active, archived], resources: store.listResources(actor) };
}

describe('ResourceTypesTab (Автоматизация → Ресурсы)', () => {
  const t = ui.calendar.admin;

  beforeEach(() => {
    vi.clearAllMocks();
    // Полифилы для Radix UI компонентов (Switch, Select, DropdownMenu, Dialog) в jsdom.
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    Element.prototype.hasPointerCapture ??= () => false;
    Element.prototype.setPointerCapture ??= () => undefined;
    Element.prototype.releasePointerCapture ??= () => undefined;
    Element.prototype.scrollIntoView ??= () => undefined;
  });

  afterEach(() => {
    cleanup();
  });

  it('показывает пустое состояние, когда типов ресурсов нет', () => {
    mockUseTypes.mockReturnValue({ data: [], isLoading: false });
    mockUseResources.mockReturnValue({ data: [], isLoading: false });
    render(<ResourceTypesTab />);
    expect(screen.getAllByText(t.emptyTypes).length).toBeGreaterThan(0);
    expect(screen.getByText(t.emptyTypesHint)).toBeTruthy();
  });

  it('показывает таблицу ресурсов типа и открывает окно настроек по шестерёнке (сохранение правил)', async () => {
    const { types, resources } = makeFixture();
    mockUseTypes.mockReturnValue({ data: types, isLoading: false });
    mockUseResources.mockImplementation((filter?: { typeId?: string }) => ({
      data: resources.filter((r) => !filter?.typeId || r.typeId === filter.typeId),
      isLoading: false,
    }));
    mockUpdate.mockResolvedValue(types[0]);

    const firstRoom = resources.find((r) => r.typeId === types[0]!.id);
    render(<ResourceTypesTab />);
    expect(screen.getByRole('heading', { name: 'Переговорные' })).toBeTruthy();
    if (firstRoom) expect(screen.getByText(firstRoom.name)).toBeTruthy();

    // Поиск в левой колонке фильтрует список типов, не сбрасывая активный тип справа.
    const search = screen.getByPlaceholderText(t.searchPlaceholder);
    fireEvent.change(search, { target: { value: 'Авто' } });
    expect(screen.queryByRole('button', { name: /Переговорные/ })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Переговорные' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Автомобили/ }));
    expect(screen.getByRole('heading', { name: 'Автомобили' })).toBeTruthy();
    fireEvent.click(screen.getByLabelText(ui.filters.reset));
    fireEvent.click(screen.getByRole('button', { name: /Переговорные/ }));

    // Открытие окна настроек типа через шестерёнку в шапке и правка правил.
    fireEvent.click(screen.getByRole('button', { name: t.settings }));
    const nameInput = screen.getByPlaceholderText(t.fields.namePlaceholder);
    fireEvent.change(nameInput, { target: { value: 'Переговорные VIP' } });
    fireEvent.click(screen.getByRole('button', { name: ui.calendar.icons.Car }));
    fireEvent.click(screen.getByTitle('Синий'));
    const switches = screen.getAllByRole('switch');
    fireEvent.click(switches[0]!);

    fireEvent.click(screen.getByRole('button', { name: ui.common.save }));

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        id: types[0]!.id,
        patch: expect.objectContaining({
          name: 'Переговорные VIP',
          icon: 'Car',
          color: 'blue',
          allowOpenEnded: true,
        }),
      }),
    );
  });

  it('переключает разделы Форма бронирования и Доступ (режим restricted) внутри окна настроек', () => {
    const { types, resources } = makeFixture();
    mockUseTypes.mockReturnValue({ data: types, isLoading: false });
    mockUseResources.mockReturnValue({ data: resources, isLoading: false });

    render(<ResourceTypesTab />);
    fireEvent.click(screen.getByRole('button', { name: t.settings }));

    fireEvent.click(screen.getByRole('button', { name: t.tabs.form }));
    expect(screen.getByText(t.formEmptyHint)).toBeTruthy();
    expect(screen.getByTestId('builder-canvas-stub')).toBeTruthy();
    expect(screen.getByTestId('builder-tray-stub')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: t.tabs.access }));
    expect(screen.getByText(t.access.bookTitle)).toBeTruthy();
    const restrictedButtons = screen.getAllByRole('radio', { name: t.access.modeRestricted });
    fireEvent.click(restrictedButtons[0]!);
    expect(screen.getAllByText('АХО').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Отдел ПТО').length).toBeGreaterThan(0);
    const checkboxes = screen.getAllByRole('checkbox');
    fireEvent.click(checkboxes[0]!);
    fireEvent.click(checkboxes[1]!);
    fireEvent.click(screen.getAllByTestId('people-picker-stub')[0]!);
    expect(screen.getAllByText('Иванов Иван').length).toBeGreaterThan(0);
    fireEvent.click(screen.getAllByLabelText(ui.common.remove)[0]!);
  });

  it('защищает системный тип Переговорные, архивирует обычный тип в окне настроек и восстанавливает из архива', async () => {
    const { types, resources } = makeFixture();
    mockUseTypes.mockReturnValue({ data: types, isLoading: false });
    mockUseResources.mockReturnValue({ data: resources, isLoading: false });
    mockArchive.mockResolvedValue(types[1]);
    mockRestore.mockResolvedValue(types.at(-1));

    render(<ResourceTypesTab />);

    // У системного типа «Переговорные» в окне настроек нет кнопки «В архив».
    fireEvent.click(screen.getByRole('button', { name: t.settings }));
    expect(screen.queryByRole('button', { name: t.archiveType })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: ui.common.cancel }));

    // Переключаемся на «Автомобили», открываем настройки и архивируем.
    fireEvent.click(screen.getByRole('button', { name: /Автомобили/ }));
    fireEvent.click(screen.getByRole('button', { name: t.settings }));
    fireEvent.click(screen.getByRole('button', { name: t.archiveType }));
    await waitFor(() => expect(mockArchive).toHaveBeenCalledWith(types[1]!.id));

    // Включаем фильтр «Показать архивные» внутри поиска слева и восстанавливаем архивный тип.
    const filterButtons = screen.getAllByRole('button', { name: t.filterButton });
    fireEvent.pointerDown(filterButtons[0]!);
    fireEvent.click(await screen.findByText(t.showArchived));
    fireEvent.click(screen.getByText('Архивные стенды'));
    expect(screen.getByText(t.archivedBanner)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: t.restoreType }));
    await waitFor(() =>
      expect(mockRestore).toHaveBeenCalledWith('47000000-0000-4000-8000-000000000099'),
    );
  });

  it('открывает диалог создания типа и создаёт новый тип', async () => {
    const { types, resources } = makeFixture();
    mockUseTypes.mockReturnValue({ data: types, isLoading: false });
    mockUseResources.mockReturnValue({ data: resources, isLoading: false });
    mockCreate.mockResolvedValue({ ...types[0]!, id: 'new-type-1', name: 'Склад' });

    render(<ResourceTypesTab />);
    fireEvent.click(screen.getByRole('button', { name: t.createType }));

    const dialogInput = screen.getByPlaceholderText(t.fields.namePlaceholder);
    fireEvent.change(dialogInput, { target: { value: 'Склад' } });
    fireEvent.click(screen.getByRole('button', { name: ui.common.create }));

    await waitFor(() =>
      expect(mockCreate).toHaveBeenCalledWith({ name: 'Склад', icon: 'Box', color: 'blue' }),
    );
  });
});
