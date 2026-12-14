// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type CalendarInvitationItem } from '@nodus/contracts';

const mockUseInvitations = vi.fn();
const mockMutate = vi.fn();
const mockOpenCard = vi.fn();

vi.mock('../../api/calendar-queues.js', () => ({
  useCalendarInvitations: (...args: unknown[]) => mockUseInvitations(...args),
}));

vi.mock('../../api/meeting-mutations.js', () => ({
  useMeetingMutation: () => ({ mutate: mockMutate, isPending: false }),
}));

vi.mock('../../../../shared/lib/card-bridge.js', () => ({
  openCardViaBridge: (...args: unknown[]) => mockOpenCard(...args),
}));

import { InvitationsDialog } from './invitations-dialog.js';

const ITEM: CalendarInvitationItem = {
  eventId: '11111111-1111-4111-8111-111111111111',
  occurrenceStart: '2026-12-15T09:00:00.000Z',
  title: 'Планёрка по объекту',
  startsAt: '2026-12-15T09:00:00.000Z',
  endsAt: '2026-12-15T10:00:00.000Z',
  allDay: false,
  visibility: 'default',
  repeating: false,
  recurrence: null,
  organizer: {
    id: '22222222-2222-4222-8222-222222222222',
    displayName: 'Иванов Иван Иванович',
    avatarUrl: null,
  },
  attendeesCount: 3,
  resourceNames: ['Переговорная №1'],
  urgent: true,
};

afterEach(() => {
  cleanup();
  mockUseInvitations.mockReset();
  mockMutate.mockReset();
  mockOpenCard.mockReset();
});

describe('InvitationsDialog (#1495)', () => {
  it('отображает срочное приглашение, отправляет быстрый ответ RSVP и открывает карточку встречи', () => {
    mockUseInvitations.mockReturnValue({
      data: { items: [ITEM] },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    const onClose = vi.fn();

    render(<InvitationsDialog open onClose={onClose} />);
    expect(screen.getByText('Планёрка по объекту')).toBeTruthy();
    expect(screen.getByText(ui.calendar.meetings.invitationsUrgent)).toBeTruthy();
    expect(screen.getByText('Переговорная №1')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: ui.calendar.meetings.answer.accepted }));
    expect(mockMutate).toHaveBeenCalledWith(
      {
        kind: 'rsvp',
        id: ITEM.eventId,
        body: {
          status: 'accepted',
          occurrenceStart: ITEM.occurrenceStart,
          scope: 'this',
        },
      },
      expect.any(Object),
    );

    fireEvent.click(screen.getByText('Планёрка по объекту'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mockOpenCard).toHaveBeenCalledWith({
      kind: 'meeting',
      id: ITEM.eventId,
      occurrenceStart: ITEM.occurrenceStart,
    });
  });

  it('показывает пустое состояние, когда неотвеченных приглашений нет', () => {
    mockUseInvitations.mockReturnValue({
      data: { items: [] },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    render(<InvitationsDialog open onClose={vi.fn()} />);
    expect(screen.getByText(ui.calendar.meetings.invitationsEmpty)).toBeTruthy();
  });
});
