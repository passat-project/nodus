// @vitest-environment jsdom
import { ui, type ResourceBooking } from '@nodus/contracts';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Box, Car } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  MOCK_ACTOR_ID,
  MOCK_RESOURCE_IDS,
  MOCK_RESOURCE_TYPE_IDS,
} from '../../api/mocks/resources-mock-store.js';
import { resourceIconOf, resourceToneOf } from '../../lib/resource-visual.js';

const mockUseBooking = vi.fn();
const mockDecide = vi.fn();
const mockReturn = vi.fn();
const mockCancel = vi.fn();
const mockOpenCard = vi.fn();

vi.mock('../../../../shared/api/read-entity-notifications.js', () => ({
  useReadEntityNotifications: vi.fn(),
}));

vi.mock('../../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({ data: [] }),
}));

vi.mock('../../../../shared/lib/card-bridge.js', () => ({
  openCardViaBridge: (...args: unknown[]) => mockOpenCard(...args),
}));

vi.mock('../../../../shared/calendar/calendar-api.js', () => ({
  useResourceBooking: (...args: unknown[]) => mockUseBooking(...args),
  useResourceTypes: () => ({ data: [] }),
  useResources: () => ({ data: [] }),
  useDecideResourceBooking: () => ({ mutateAsync: mockDecide, isPending: false }),
  useReturnResourceBooking: () => ({ mutateAsync: mockReturn, isPending: false }),
  useCancelResourceBooking: () => ({ mutateAsync: mockCancel, isPending: false }),
}));

vi.mock('../dialogs/booking-form-dialog.js', () => ({
  BookingFormDialog: ({ open }: { open: boolean }) =>
    open ? <div data-testid="booking-edit-dialog" /> : null,
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { BookingCard } from './booking-card.js';

/** Базовая фикстура бронирования для тестов BookingCard. */
function makeBooking(overrides: Partial<ResourceBooking> = {}): ResourceBooking {
  return {
    id: 'b-card-1',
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
    holderUserId: MOCK_ACTOR_ID,
    holder: { id: MOCK_ACTOR_ID, displayName: 'Админ Админович', avatarUrl: null },
    createdById: MOCK_ACTOR_ID,
    title: 'Поездка на объект',
    comment: 'Взять документы',
    startsAt: '2026-12-15T06:00:00.000Z',
    endsAt: '2026-12-15T09:00:00.000Z',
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
    ...overrides,
  };
}

describe('resource-visual (иконки и цветовые тона)', () => {
  it('возвращает известные иконку/тон и фолбэки Box/slate для неизвестных значений', () => {
    expect(resourceIconOf('Car')).toBe(Car);
    expect(resourceIconOf('unknown-icon')).toBe(Box);
    expect(resourceIconOf(null)).toBe(Box);
    expect(resourceToneOf('emerald').key).toBe('emerald');
    expect(resourceToneOf('nonexistent').key).toBe('slate');
    expect(resourceToneOf(undefined).key).toBe('slate');
  });
});

describe('BookingCard (карточка бронирования)', () => {
  const t = ui.calendar.bookingCard;

  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.hasPointerCapture ??= () => false;
    Element.prototype.setPointerCapture ??= () => undefined;
    Element.prototype.releasePointerCapture ??= () => undefined;
  });

  afterEach(() => cleanup());

  it('показывает скелетон загрузки и заглушку 404 при отсутствии брони', () => {
    mockUseBooking.mockReturnValue({ data: undefined, isLoading: true, isError: false });
    const { rerender } = render(<BookingCard bookingId="b-404" />);
    expect(document.querySelector('[data-slot="skeleton"]')).toBeTruthy();

    mockUseBooking.mockReturnValue({ data: undefined, isLoading: false, isError: true });
    rerender(<BookingCard bookingId="b-404" />);
    expect(screen.getByText(t.notFound)).toBeTruthy();
  });

  it('поддерживает согласование и отклонение с причиной в статусе pending (canDecide)', async () => {
    const booking = makeBooking({
      status: 'pending',
      permissions: { canEdit: false, canCancel: false, canDecide: true, canReturn: false },
    });
    mockUseBooking.mockReturnValue({ data: booking, isLoading: false, isError: false });
    mockDecide.mockResolvedValue(booking);

    render(<BookingCard bookingId={booking.id} />);
    expect(screen.getByText(t.statuses.pending)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: t.approve }));
    await waitFor(() =>
      expect(mockDecide).toHaveBeenCalledWith({
        id: booking.id,
        body: { decision: 'approve', reason: null },
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: t.reject }));
    fireEvent.change(screen.getByPlaceholderText(t.rejectReasonPlaceholder), {
      target: { value: 'Машина на ТО' },
    });
    fireEvent.click(screen.getByRole('button', { name: t.reject }));
    await waitFor(() =>
      expect(mockDecide).toHaveBeenLastCalledWith({
        id: booking.id,
        body: { decision: 'reject', reason: 'Машина на ТО' },
      }),
    );
  });

  it('выполняет возврат, редактирование и отмену серии со scope (canReturn/canEdit/canCancel)', async () => {
    const seriesBooking = makeBooking({
      seriesId: 'series-1',
      linkedChildBooking: {
        id: 'child-1',
        resourceId: MOCK_RESOURCE_IDS.driverMain,
        resourceName: 'Водитель Петров',
        ownerUserId: null,
        status: 'confirmed',
      },
      permissions: { canEdit: true, canCancel: true, canDecide: false, canReturn: true },
    });
    mockUseBooking.mockReturnValue({ data: seriesBooking, isLoading: false, isError: false });
    mockReturn.mockResolvedValue(seriesBooking);
    mockCancel.mockResolvedValue({ cancelledCount: 3 });

    render(<BookingCard bookingId={seriesBooking.id} />);
    expect(screen.getByText('Водитель Петров')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: t.returnAction }));
    await waitFor(() => expect(mockReturn).toHaveBeenCalledWith(seriesBooking.id));

    fireEvent.click(screen.getByRole('button', { name: t.editAction }));
    expect(screen.getByTestId('booking-edit-dialog')).toBeTruthy();

    fireEvent.pointerDown(screen.getByRole('button', { name: t.cancelAction }));
    fireEvent.click(await screen.findByText(t.cancelScopeFollowing));
    await waitFor(() =>
      expect(mockCancel).toHaveBeenCalledWith({
        id: seriesBooking.id,
        body: { scope: 'following' },
      }),
    );
  });

  it('маскирует детали при detailsHidden=true и открывает linkedParentBooking по клику', () => {
    const hiddenChild = makeBooking({
      detailsHidden: true,
      hideDetails: true,
      decisionReason: 'Согласовано',
      returnedAt: '2026-12-15T08:30:00.000Z',
      linkedParentBookingId: 'parent-99',
      linkedParentBooking: {
        id: 'parent-99',
        resourceId: MOCK_RESOURCE_IDS.transporter,
        resourceName: 'VW Transporter',
        title: 'Поездка',
        detailsHidden: false,
      },
      permissions: { canEdit: false, canCancel: false, canDecide: false, canReturn: false },
    });
    mockUseBooking.mockReturnValue({ data: hiddenChild, isLoading: false, isError: false });

    render(<BookingCard bookingId={hiddenChild.id} />);

    expect(screen.getByText(ui.calendar.resources.hiddenBarTitle)).toBeTruthy();
    expect(screen.getByText(t.hiddenPlaceholder)).toBeTruthy();
    expect(screen.queryByText('Взять документы')).toBeNull();
    expect(screen.getByText(t.linkedManagedHint)).toBeTruthy();
    // При `detailsHidden=true` причина решения также скрыта от посторонних.
    expect(screen.queryByText('Согласовано')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'VW Transporter' }));
    expect(mockOpenCard).toHaveBeenCalledWith({ kind: 'booking', id: 'parent-99' });
  });
});
