// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type ResourceBooking } from '@nodus/contracts';

const mockUseRequests = vi.fn();
const mockDecideAsync = vi.fn();
const mockOpenCard = vi.fn();

vi.mock('../../api/calendar-queues.js', () => ({
  useResourceApprovalRequests: (...args: unknown[]) => mockUseRequests(...args),
}));

vi.mock('../../../../shared/calendar/calendar-api.js', () => ({
  useDecideResourceBooking: () => ({ mutateAsync: mockDecideAsync, isPending: false }),
}));

vi.mock('../../../../shared/lib/card-bridge.js', () => ({
  openCardViaBridge: (...args: unknown[]) => mockOpenCard(...args),
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { ResourceRequestsDialog } from './resource-requests-dialog.js';

const BOOKING: ResourceBooking = {
  id: '33333333-3333-4333-8333-333333333333',
  resourceId: '44444444-4444-4444-8444-444444444444',
  resourceName: 'Skoda Octavia',
  resourceTypeId: '55555555-5555-4555-8555-555555555555',
  resourceColor: 'amber',
  seriesId: null,
  eventId: null,
  linkedParentBookingId: null,
  linkedChildBooking: {
    id: '66666666-6666-4666-8666-666666666666',
    resourceId: '77777777-7777-4777-8777-777777777777',
    resourceName: 'Водитель Петров',
    ownerUserId: null,
    status: 'pending',
  },
  linkedParentBooking: null,
  holderUserId: '88888888-8888-4888-8888-888888888888',
  holder: {
    id: '88888888-8888-4888-8888-888888888888',
    displayName: 'Сидоров Алексей Петрович',
    avatarUrl: null,
  },
  createdById: '88888888-8888-4888-8888-888888888888',
  title: 'Выезд в Брест',
  comment: 'Отвезти проектную документацию',
  startsAt: '2026-12-15T06:00:00.000Z',
  endsAt: '2026-12-15T15:00:00.000Z',
  slotIndex: 0,
  status: 'pending',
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
  createdAt: '2026-12-14T06:00:00.000Z',
  updatedAt: '2026-12-14T06:00:00.000Z',
  permissions: { canEdit: false, canCancel: false, canDecide: true, canReturn: false },
};

afterEach(() => {
  cleanup();
  mockUseRequests.mockReset();
  mockDecideAsync.mockReset();
  mockOpenCard.mockReset();
});

describe('ResourceRequestsDialog (#1495)', () => {
  it('отображает срочную заявку, одобряет, отклоняет с причиной и открывает карточку брони', async () => {
    mockUseRequests.mockReturnValue({
      data: { items: [{ booking: BOOKING, urgent: true }], canReview: true },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    mockDecideAsync.mockResolvedValue(BOOKING);
    const onClose = vi.fn();

    render(<ResourceRequestsDialog open onClose={onClose} />);
    expect(screen.getByText('Skoda Octavia')).toBeTruthy();
    expect(screen.getByText('Водитель Петров')).toBeTruthy();
    expect(screen.getByText(ui.calendar.requests.urgent)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: ui.calendar.requests.approve }));
    await waitFor(() =>
      expect(mockDecideAsync).toHaveBeenCalledWith({
        id: BOOKING.id,
        body: { decision: 'approve', reason: null },
      }),
    );

    // Отклонение с причиной.
    fireEvent.click(screen.getByRole('button', { name: ui.calendar.requests.reject }));
    const input = screen.getByLabelText(ui.calendar.bookingCard.rejectReasonPlaceholder);
    fireEvent.change(input, { target: { value: 'Автомобиль на ТО' } });
    fireEvent.click(screen.getByRole('button', { name: ui.calendar.requests.rejectSubmit }));
    await waitFor(() =>
      expect(mockDecideAsync).toHaveBeenCalledWith({
        id: BOOKING.id,
        body: { decision: 'reject', reason: 'Автомобиль на ТО' },
      }),
    );

    // Отклонение по Enter и сохранность черновика при одобрении другой строки.
    fireEvent.click(screen.getByRole('button', { name: ui.calendar.requests.reject }));
    const input2 = screen.getByLabelText(ui.calendar.bookingCard.rejectReasonPlaceholder);
    fireEvent.change(input2, { target: { value: 'Нет водителя' } });
    fireEvent.keyDown(input2, { key: 'Enter' });
    await waitFor(() =>
      expect(mockDecideAsync).toHaveBeenLastCalledWith({
        id: BOOKING.id,
        body: { decision: 'reject', reason: 'Нет водителя' },
      }),
    );

    fireEvent.click(screen.getByText('Skoda Octavia'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mockOpenCard).toHaveBeenCalledWith({ kind: 'booking', id: BOOKING.id });
  });

  it('показывает пустое состояние, когда заявок нет', () => {
    mockUseRequests.mockReturnValue({
      data: { items: [], canReview: true },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    render(<ResourceRequestsDialog open onClose={vi.fn()} />);
    expect(screen.getByText(ui.calendar.requests.empty)).toBeTruthy();
  });
});
