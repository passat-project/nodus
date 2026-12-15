// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DEFAULT_RESOURCE_TYPE_ACCESS, ui, type ResourceType } from '@nodus/contracts';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ResourcesMockStore } from '../../api/mocks/resources-mock-store.js';

const mockUpdate = vi.fn();
const mockArchive = vi.fn();
const mockRestore = vi.fn();
const mockCreate = vi.fn();
const mockUseTypes = vi.fn();

vi.mock('../../../../shared/calendar/calendar-api.js', () => ({
  useResourceTypes: (...args: unknown[]) => mockUseTypes(...args),
  useUpdateResourceType: () => ({ mutateAsync: mockUpdate, isPending: false }),
  useArchiveResourceType: () => ({ mutateAsync: mockArchive, isPending: false }),
  useRestoreResourceType: () => ({ mutateAsync: mockRestore, isPending: false }),
  useCreateResourceType: () => ({ mutateAsync: mockCreate, isPending: false }),
}));

vi.mock('../../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({ data: [] }),
}));

vi.mock('../../../../shared/api/roles.js', () => ({
  useRoles: () => ({ data: [{ id: 'role-1', name: 'АХО' }] }),
}));

vi.mock('../../../../shared/api/departments-list.js', () => ({
  useDepartmentsList: () => [{ id: 'dep-1', name: 'Отдел ПТО', depth: 0, isActive: true }],
}));

vi.mock('../../../../shared/api/users-list.js', () => ({
  useActiveUsersList: () => ({
    data: {
      items: [
        {
          id: 'u-1',
          displayName: 'Иванов Иван',
          email: 'ivanov@nodus.local',
          positionName: 'Инженер',
          avatarUrl: null,
        },
      ],
    },
  }),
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

vi.mock('../../../../shared/views/list-ext/saved-views-api.js', () => ({
  useFilterWorkspaceQuery: () => ({ data: undefined, isPending: false }),
  useCreateSavedView: () => ({ mutateAsync: vi.fn() }),
  useUpdateSavedView: () => ({ mutateAsync: vi.fn() }),
  useDeleteSavedView: () => ({ mutateAsync: vi.fn() }),
  useUpsertFilterPrefs: () => ({ mutate: vi.fn() }),
  useApplyCompanyFilterDefaults: () => ({ mutateAsync: vi.fn() }),
}));

import { ResourceTypesTab } from './resource-types-tab.js';

function renderTab() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ResourceTypesTab />
    </QueryClientProvider>,
  );
}

/** Создаёт набор типов (живые + один архивный) на основе ResourcesMockStore. */
function makeTypesFixture(): ResourceType[] {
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
  return [...active, archived];
}

describe('ResourceTypesTab (Автоматизация → Ресурсы)', () => {
  const t = ui.calendar.admin;

  beforeEach(() => {
    vi.clearAllMocks();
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
    mockUseTypes.mockReturnValue({ data: [], isLoading: false, isError: false, refetch: vi.fn() });
    renderTab();
    expect(screen.getByText(t.emptyTypes)).toBeTruthy();
    expect(screen.getByText(t.emptyTypesHint)).toBeTruthy();
  });

  it('рендерит таблицу типов, открывает настройки по клику на строку и сохраняет правила', async () => {
    const types = makeTypesFixture();
    mockUseTypes.mockReturnValue({
      data: types,
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    mockUpdate.mockResolvedValue(types[0]);

    renderTab();
    expect(screen.getByText('Переговорные')).toBeTruthy();
    expect(screen.getByText('Автомобили')).toBeTruthy();

    // Клик по строке «Переговорные» открывает окно настроек типа.
    fireEvent.click(screen.getByText('Переговорные'));
    const nameInput = screen.getByPlaceholderText(t.fields.namePlaceholder);
    fireEvent.change(nameInput, { target: { value: 'Переговорные VIP' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Синий' }));
    const switches = screen.getAllByRole('switch');
    fireEvent.click(switches[0]!);

    fireEvent.click(screen.getByRole('button', { name: ui.common.save }));

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        id: types[0]!.id,
        patch: expect.objectContaining({
          name: 'Переговорные VIP',
          color: 'blue',
          allowOpenEnded: true,
        }),
      }),
    );
  });

  it('переключает разделы Форма бронирования и Доступ (паттерн RegistryAccessEditor)', async () => {
    const types = makeTypesFixture();
    mockUseTypes.mockReturnValue({
      data: types,
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });

    renderTab();
    fireEvent.click(screen.getByText('Переговорные'));

    fireEvent.click(screen.getByRole('button', { name: t.tabs.form }));
    expect(screen.getByText(t.formEmptyHint)).toBeTruthy();
    expect(screen.getByTestId('builder-canvas-stub')).toBeTruthy();
    expect(screen.getByTestId('builder-tray-stub')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: t.tabs.access }));
    expect(screen.getByText(t.access.everyoneTitle)).toBeTruthy();
    // Добавляем роль «АХО» через компактный поповер «+ Добавить».
    fireEvent.click(screen.getByRole('button', { name: t.access.addGrant }));
    fireEvent.click(await screen.findByText('АХО'));
    expect(screen.getByText('АХО')).toBeTruthy();

    // Убираем выданную роль кнопкой удаления.
    fireEvent.click(screen.getByLabelText(`${t.access.removeGrant}: АХО`));
    expect(screen.queryByText('АХО')).toBeNull();
  });

  it('защищает системный тип Переговорные, архивирует обычный тип и восстанавливает архивный', async () => {
    const types = makeTypesFixture();
    mockUseTypes.mockReturnValue({
      data: types,
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    mockArchive.mockResolvedValue(types[1]);
    mockRestore.mockResolvedValue(types.at(-1));

    renderTab();

    // У системного типа «Переговорные» в окне настроек нет кнопки «В архив».
    fireEvent.click(screen.getByText('Переговорные'));
    expect(screen.queryByRole('button', { name: t.archiveType })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: ui.common.cancel }));

    // Открываем «Автомобили» и архивируем в окне настроек.
    fireEvent.click(screen.getByText('Автомобили'));
    fireEvent.click(screen.getByRole('button', { name: t.archiveType }));
    await waitFor(() => expect(mockArchive).toHaveBeenCalledWith(types[1]!.id));

    // Открываем панель фильтров в строке поиска, выбираем пресет «Показать архивные» и восстанавливаем архивный тип.
    fireEvent.click(screen.getByPlaceholderText(t.searchPlaceholder));
    fireEvent.click(await screen.findByText(t.showArchived));
    fireEvent.click(screen.getByText('Архивные стенды'));
    fireEvent.click(screen.getByRole('button', { name: t.restoreType }));
    await waitFor(() =>
      expect(mockRestore).toHaveBeenCalledWith('47000000-0000-4000-8000-000000000099'),
    );
  });

  it('открывает диалог создания типа и создаёт новый тип', async () => {
    const types = makeTypesFixture();
    mockUseTypes.mockReturnValue({
      data: types,
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    mockCreate.mockResolvedValue({ ...types[0]!, id: 'new-type-1', name: 'Склад' });

    renderTab();
    fireEvent.click(screen.getByRole('button', { name: ui.common.create }));

    const dialogInput = screen.getByPlaceholderText(t.fields.namePlaceholder);
    fireEvent.change(dialogInput, { target: { value: 'Склад' } });
    fireEvent.click(screen.getByRole('button', { name: ui.common.create }));

    await waitFor(() =>
      expect(mockCreate).toHaveBeenCalledWith({ name: 'Склад', icon: 'Box', color: 'blue' }),
    );
  });
});
