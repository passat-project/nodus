// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ui, type Resource, type ResourceBooking, type ResourceType } from '@nodus/contracts';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  MOCK_ACTOR_ID,
  MOCK_OTHER_USER_ID,
  MOCK_RESOURCE_IDS,
  MOCK_RESOURCE_TYPE_IDS,
  ResourcesMockStore,
} from '../api/mocks/resources-mock-store.js';

let mockSearch: Record<string, unknown> = {};
const mockNavigate = vi.fn();
const mockUpdateMutate = vi.fn();
const mockOpenCard = vi.fn();
const mockUseTypes = vi.fn();
const mockUseResources = vi.fn();
const mockUseBookings = vi.fn();

vi.mock('@tanstack/react-router', () => ({
  useSearch: () => mockSearch,
  useNavigate: () => mockNavigate,
}));

vi.mock('../../../shared/auth-store.js', () => {
  const state = { user: { id: MOCK_ACTOR_ID, displayName: 'Админ Админович' } };
  const useAuthStore = Object.assign((sel: (s: typeof state) => unknown) => sel(state), {
    getState: () => state,
    subscribe: () => () => undefined,
  });
  return { useAuthStore };
});

vi.mock('../../../shared/lib/use-mobile.js', () => ({
  useIsMobile: () => false,
}));

vi.mock('../../../shared/lib/card-bridge.js', () => ({
  openCardViaBridge: (...args: unknown[]) => mockOpenCard(...args),
}));

vi.mock('../../../shared/calendar/calendar-api.js', () => ({
  useResourceTypes: (...args: unknown[]) => mockUseTypes(...args),
  useResources: (...args: unknown[]) => mockUseResources(...args),
  useResourceBookings: (...args: unknown[]) => mockUseBookings(...args),
  useUpdateResourceBooking: () => ({ mutate: mockUpdateMutate, isPending: false }),
  useDecideResourceBooking: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useWorkCalendarRange: () => ({ days: [], map: new Map(), isPending: false, isError: false }),
}));

vi.mock('../../../shared/calendar/calendar-queries.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../../shared/calendar/calendar-queries.js')>();
  return {
    ...actual,
    useResourceTypes: (...args: unknown[]) => mockUseTypes(...args),
    useResources: (...args: unknown[]) => mockUseResources(...args),
    useResourceBookings: (...args: unknown[]) => mockUseBookings(...args),
  };
});

vi.mock('../../../shared/api/users-list.js', () => ({
  useActiveUsersList: () => ({ data: { items: [] } }),
  useUsersList: () => ({ data: { items: [] } }),
}));

vi.mock('../../../shared/custom-fields/filter-defs.js', () => ({
  useCustomFieldFilterDefs: () => [],
}));

vi.mock('../../../shared/views/list-ext/saved-views-api.js', () => ({
  useFilterWorkspaceQuery: () => ({ data: undefined, isPending: false }),
  useCreateSavedView: () => ({ mutateAsync: vi.fn() }),
  useUpdateSavedView: () => ({ mutateAsync: vi.fn() }),
  useDeleteSavedView: () => ({ mutateAsync: vi.fn() }),
  useUpsertFilterPrefs: () => ({ mutate: vi.fn() }),
  useApplyCompanyFilterDefaults: () => ({ mutateAsync: vi.fn() }),
}));

vi.mock('../../../shared/access/module-access-matrix.js', () => ({
  ModuleAccessMatrix: ({ module }: { module: string }) => (
    <div data-testid="access-matrix">{module}</div>
  ),
}));

vi.mock('../components/dialogs/resource-passport-dialog.js', () => ({
  ResourcePassportDialog: ({ open }: { open: boolean }) =>
    open ? <div data-testid="resource-passport-dialog" /> : null,
}));

vi.mock('../components/dialogs/booking-form-dialog.js', () => ({
  BookingFormDialog: ({ open }: { open: boolean }) =>
    open ? <div data-testid="booking-form-dialog" /> : null,
}));

import { CalendarPage } from './calendar-page.js';

/** Собирает фикстуры типов, ресурсов (включая «На ТО» и пул) и броней на дату 2026-12-15. */
function buildCalendarFixtures(): {
  types: ResourceType[];
  resources: Resource[];
  bookings: ResourceBooking[];
} {
  const store = new ResourcesMockStore();
  const actor = {
    id: MOCK_ACTOR_ID,
    displayName: 'Админ',
    canManageAll: true,
    canManageWorkflow: true,
  };
  const types = store.listTypes(actor);
  const resources = store.listResources(actor).map((r) => {
    if (r.id === MOCK_RESOURCE_IDS.smallRoom) return { ...r, status: 'maintenance' as const };
    if (r.id === MOCK_RESOURCE_IDS.driverMain) return { ...r, ownerUserId: MOCK_ACTOR_ID };
    return r;
  });
  const bookings: ResourceBooking[] = [
    {
      id: 'b-visible',
      resourceId: MOCK_RESOURCE_IDS.confHall11,
      resourceName: 'Конференц-зал №11',
      resourceTypeId: MOCK_RESOURCE_TYPE_IDS.meetingRooms,
      resourceColor: 'emerald',
      slotIndex: 0,
      seriesId: null,
      eventId: null,
      linkedParentBookingId: null,
      linkedChildBooking: null,
      linkedParentBooking: null,
      holderUserId: MOCK_ACTOR_ID,
      holder: { id: MOCK_ACTOR_ID, displayName: 'Админ Админович', avatarUrl: null },
      createdById: MOCK_ACTOR_ID,
      title: 'Планёрка по объекту',
      comment: null,
      startsAt: '2026-12-15T06:00:00.000Z',
      endsAt: '2026-12-15T08:00:00.000Z',
      status: 'confirmed',
      hideDetails: false,
      detailsHidden: false,
      customFields: {},
      customFieldRefs: [],
      decidedById: null,
      decidedAt: null,
      decisionReason: null,
      returnedAt: null,
      returnedById: null,
      recurrence: null,
      permissions: { canEdit: true, canCancel: true, canDecide: false, canReturn: true },
      createdAt: '2026-12-10T06:00:00.000Z',
      updatedAt: '2026-12-10T06:00:00.000Z',
    },
    {
      id: 'b-hidden',
      resourceId: MOCK_RESOURCE_IDS.skoda,
      resourceName: 'Škoda Octavia',
      resourceTypeId: MOCK_RESOURCE_TYPE_IDS.vehicles,
      resourceColor: 'blue',
      slotIndex: 0,
      seriesId: null,
      eventId: null,
      linkedParentBookingId: null,
      linkedChildBooking: null,
      linkedParentBooking: null,
      holderUserId: MOCK_OTHER_USER_ID,
      holder: { id: MOCK_OTHER_USER_ID, displayName: 'Петров Пётр', avatarUrl: null },
      createdById: MOCK_OTHER_USER_ID,
      title: null,
      comment: null,
      startsAt: '2026-12-15T09:00:00.000Z',
      endsAt: '2026-12-15T11:00:00.000Z',
      status: 'pending',
      hideDetails: true,
      detailsHidden: true,
      customFields: {},
      customFieldRefs: [],
      decidedById: null,
      decidedAt: null,
      decisionReason: null,
      returnedAt: null,
      returnedById: null,
      recurrence: null,
      permissions: { canEdit: false, canCancel: false, canDecide: false, canReturn: false },
      createdAt: '2026-12-10T06:00:00.000Z',
      updatedAt: '2026-12-10T06:00:00.000Z',
    },
  ];
  return { types, resources, bookings };
}

/** Оборачивает элемент в QueryClientProvider для тестов. */
function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <CalendarPage />
    </QueryClientProvider>,
  );
}

describe('CalendarPage (Календарь → Ресурсы)', () => {
  const t = ui.calendar.resources;

  beforeEach(() => {
    vi.clearAllMocks();
    mockSearch = { tab: 'resources', date: '2026-12-15', scale: 'day' };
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

  it('переключается на матрицу доступа при tab=access', () => {
    mockSearch = { tab: 'access' };
    renderPage();
    expect(screen.getByTestId('access-matrix').textContent).toBe('calendar');
  });

  it('рендерит тулбар, Ганта, бейджи На ТО/пул/detailsHidden и открывает карточку брони и диалоги', async () => {
    const { types, resources, bookings } = buildCalendarFixtures();
    mockUseTypes.mockReturnValue({ data: types, isLoading: false });
    mockUseResources.mockReturnValue({ data: resources, isLoading: false });
    mockUseBookings.mockReturnValue({ data: bookings, isPlaceholderData: false });

    renderPage();

    // Тулбар: единая строка поиска и фильтров ListToolbar, главная кнопка, «Добавить ресурс» и «Сегодня».
    const searchInput = screen.getByPlaceholderText(t.searchPlaceholder);
    expect(searchInput).toBeTruthy();
    expect(screen.getByRole('button', { name: t.addResource })).toBeTruthy();
    expect(screen.getByRole('button', { name: t.bookResource })).toBeTruthy();

    // Открытие панели фильтра по клику на поле поиска показывает пресеты «Мои брони» и «Мои поездки».
    fireEvent.click(searchInput);
    expect(await screen.findByRole('button', { name: t.presetMyBookings })).toBeTruthy();
    expect(screen.getByRole('button', { name: t.presetMyTrips })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: t.presetMyBookings }));
    fireEvent.click(screen.getByRole('button', { name: t.presetAll }));
    fireEvent.click(screen.getByLabelText(ui.absences.prevPeriod));
    fireEvent.click(screen.getByLabelText(ui.absences.nextPeriod));
    fireEvent.click(screen.getByRole('button', { name: t.today }));

    // Переключение масштаба через Select.
    fireEvent.click(screen.getByRole('combobox', { name: t.scaleLabel }));
    fireEvent.click(await screen.findByText(t.scales.list));
    expect(mockNavigate).toHaveBeenCalled();

    // Однострочные индикаторы на строках ресурсов: иконка ТО и компактный счётчик пула «5/5».
    expect(screen.getByLabelText(t.statusMaintenance)).toBeTruthy();
    expect(screen.getByText(t.availableShort(5, 5))).toBeTruthy();

    // Полосы бронирований на Ганте: обычная и скрытая (detailsHidden).
    const visibleBar = document.querySelector('[data-resource-booking-bar="b-visible"]')!;
    const hiddenBar = document.querySelector('[data-resource-booking-bar="b-hidden"]')!;
    expect(visibleBar.textContent).toContain('Планёрка по объекту');
    expect(hiddenBar.textContent).toContain(t.hiddenBarTitle);

    fireEvent.click(visibleBar);
    expect(mockOpenCard).toHaveBeenCalledWith({ kind: 'booking', id: 'b-visible' });

    // Открытие диалогов «+ Добавить ресурс» и «+ Забронировать».
    fireEvent.click(screen.getByRole('button', { name: t.addResource }));
    expect(screen.getByTestId('resource-passport-dialog')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: t.bookResource }));
    expect(screen.getByTestId('booking-form-dialog')).toBeTruthy();
  });

  it('рендерит ResourcesListView в масштабе list и открывает бронь по клику на строку', () => {
    const { types, resources, bookings } = buildCalendarFixtures();
    mockSearch = { tab: 'resources', date: '2026-12-15', scale: 'list' };
    mockUseTypes.mockReturnValue({ data: types, isLoading: false });
    mockUseResources.mockReturnValue({ data: resources, isLoading: false });
    mockUseBookings.mockReturnValue({ data: bookings, isPlaceholderData: false });

    renderPage();

    expect(document.querySelector('[data-resources-list]')).toBeTruthy();
    expect(screen.getByText('Планёрка по объекту')).toBeTruthy();
    expect(screen.getByText(t.hiddenBarTitle)).toBeTruthy();

    fireEvent.click(screen.getByText('Планёрка по объекту'));
    expect(mockOpenCard).toHaveBeenCalledWith({ kind: 'booking', id: 'b-visible' });
  });

  it('прямая ссылка с ?type и ?scale сохраняет явный scale и очищает type/preset из URL', () => {
    const { types, resources, bookings } = buildCalendarFixtures();
    mockSearch = {
      tab: 'resources',
      date: '2026-12-15',
      type: MOCK_RESOURCE_TYPE_IDS.vehicles,
      scale: 'month',
    };
    mockUseTypes.mockReturnValue({ data: types, isLoading: false });
    mockUseResources.mockReturnValue({ data: resources, isLoading: false });
    mockUseBookings.mockReturnValue({ data: bookings, isPlaceholderData: false });

    renderPage();

    // Навигация вызвана только для очистки type/preset, но не перебивает scale=month на defaultScale типа.
    const calls = mockNavigate.mock.calls.map(([arg]) =>
      (arg as { search: (prev: Record<string, unknown>) => Record<string, unknown> }).search(
        mockSearch,
      ),
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ scale: 'month', type: undefined, preset: undefined });
  });
});
