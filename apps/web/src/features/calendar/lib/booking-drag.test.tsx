// @vitest-environment jsdom
import { ui, type ResourceBooking } from '@nodus/contracts';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  MOCK_ACTOR_ID,
  MOCK_RESOURCE_IDS,
  MOCK_RESOURCE_TYPE_IDS,
} from '../api/mocks/resources-mock-store.js';
import { BookingChangeDialog } from '../components/dialogs/booking-change-dialog.js';
import { buildBookingDragProposal } from './booking-drag.js';

/** Создаёт базовую бронь для тестов расчёта переноса и окна подтверждения. */
function makeBooking(overrides: Partial<ResourceBooking> = {}): ResourceBooking {
  return {
    id: 'b-drag-1',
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
    holder: { id: MOCK_ACTOR_ID, displayName: 'Иванов Иван', avatarUrl: null },
    createdById: MOCK_ACTOR_ID,
    title: 'Совещание',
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
    permissions: { canEdit: true, canCancel: true, canDecide: false, canReturn: false },
    createdAt: '2026-12-10T06:00:00.000Z',
    updatedAt: '2026-12-10T06:00:00.000Z',
    ...overrides,
  };
}

describe('buildBookingDragProposal (перенос и растяжение брони на Ганте)', () => {
  it('сдвигает однодневную бронь по слотам в масштабе «День»', () => {
    const proposal = buildBookingDragProposal(makeBooking(), 'move', 2, 'slot');
    expect(proposal).not.toBeNull();
    expect(proposal?.startsAt).toBe('2026-12-15T07:00:00.000Z');
    expect(proposal?.endsAt).toBe('2026-12-15T09:00:00.000Z');
    expect(proposal?.next).toEqual({
      startDate: '2026-12-15',
      endDate: '2026-12-15',
      startTime: '10:00',
      endTime: '12:00',
    });
  });

  it('сдвигает бронь по дням в масштабах Неделя/Месяц с сохранением времени', () => {
    const proposal = buildBookingDragProposal(makeBooking(), 'move', 2, 'day');
    expect(proposal).not.toBeNull();
    expect(proposal?.startsAt).toBe('2026-12-17T06:00:00.000Z');
    expect(proposal?.endsAt).toBe('2026-12-17T08:00:00.000Z');
    expect(proposal?.next).toEqual({ startDate: '2026-12-17', endDate: '2026-12-17' });
  });

  it('отклоняет бессрочную бронь, чужую без прав, нулевой сдвиг и многодневную в масштабе День', () => {
    expect(buildBookingDragProposal(makeBooking({ endsAt: null }), 'move', 1, 'day')).toBeNull();
    expect(
      buildBookingDragProposal(
        makeBooking({
          permissions: { canEdit: false, canCancel: false, canDecide: false, canReturn: false },
        }),
        'move',
        1,
        'day',
      ),
    ).toBeNull();
    expect(buildBookingDragProposal(makeBooking(), 'move', 0, 'day')).toBeNull();
    expect(
      buildBookingDragProposal(
        makeBooking({
          startsAt: '2026-12-15T06:00:00.000Z',
          endsAt: '2026-12-16T08:00:00.000Z',
        }),
        'move',
        1,
        'slot',
      ),
    ).toBeNull();
  });
});

describe('BookingChangeDialog (окно подтверждения переноса брони)', () => {
  afterEach(() => cleanup());

  it('показывает Было/Станет, маскирует заголовок при detailsHidden и вызывает onConfirm/onCancel', () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const t = ui.calendar.bookingCard;

    const { rerender } = render(
      <BookingChangeDialog
        booking={makeBooking()}
        nextStartsAt="2026-12-15T07:00:00.000Z"
        nextEndsAt="2026-12-15T09:00:00.000Z"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );
    expect(screen.getByText('Конференц-зал №11 · Совещание')).toBeTruthy();
    expect(screen.getByText(t.dragFrom)).toBeTruthy();
    expect(screen.getByText(t.dragTo)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: t.dragConfirmApply }));
    expect(onConfirm).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: ui.common.cancel }));
    expect(onCancel).toHaveBeenCalledTimes(1);

    // При скрытых деталях заголовок брони не раскрывается.
    rerender(
      <BookingChangeDialog
        booking={makeBooking({ detailsHidden: true })}
        nextStartsAt="2026-12-15T07:00:00.000Z"
        nextEndsAt="2026-12-15T09:00:00.000Z"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );
    expect(screen.getByText('Конференц-зал №11')).toBeTruthy();
    expect(screen.queryByText(/Совещание/)).toBeNull();
  });
});
