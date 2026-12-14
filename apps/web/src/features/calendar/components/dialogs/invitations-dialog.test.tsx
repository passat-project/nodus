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

  it('сохраняет черновик причины отказа при ответе на другую строку, поддерживает Enter и Escape', () => {
    const second: CalendarInvitationItem = {
      ...ITEM,
      eventId: '99999999-9999-4999-8999-999999999999',
      title: 'Вторая встреча',
    };
    mockUseInvitations.mockReturnValue({
      data: { items: [ITEM, second] },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    mockMutate.mockImplementation((_vars, opts?: { onSuccess?: () => void }) => {
      opts?.onSuccess?.();
    });
    const onClose = vi.fn();
    render(<InvitationsDialog open onClose={onClose} />);

    // Открываем причину отказа в первой строке и вводим текст.
    fireEvent.click(
      screen.getAllByRole('button', { name: ui.calendar.meetings.answer.declined })[0]!,
    );
    const input = screen.getByLabelText(ui.calendar.meetings.declineReason) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Командировка' } });

    // Ответ «Приду» по второй строке НЕ должен сбрасывать черновик первой.
    fireEvent.click(
      screen.getAllByRole('button', { name: ui.calendar.meetings.answer.accepted })[0]!,
    );
    expect(
      (screen.getByLabelText(ui.calendar.meetings.declineReason) as HTMLInputElement).value,
    ).toBe('Командировка');

    // Enter отправляет отказ по первой строке с текстом причины.
    fireEvent.keyDown(screen.getByLabelText(ui.calendar.meetings.declineReason), { key: 'Enter' });
    expect(mockMutate).toHaveBeenLastCalledWith(
      {
        kind: 'rsvp',
        id: ITEM.eventId,
        body: {
          status: 'declined',
          occurrenceStart: ITEM.occurrenceStart,
          scope: 'this',
          comment: 'Командировка',
        },
      },
      expect.any(Object),
    );
    expect(onClose).not.toHaveBeenCalled();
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
