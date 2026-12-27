// @vitest-environment jsdom
import {
  ErrorCode,
  Permission,
  ui,
  type Resource,
  type ResourceBooking,
  type ResourceType,
} from '@nodus/contracts';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '../../../../shared/api-client.js';
import {
  MOCK_ACTOR_ID,
  MOCK_RESOURCE_IDS,
  MOCK_RESOURCE_TYPE_IDS,
  ResourcesMockStore,
} from '../../api/mocks/resources-mock-store.js';

const mockCreateBooking = vi.fn();
const mockUpdateBooking = vi.fn();
const mockCheckAvail = vi.fn();

vi.mock('../../../../shared/auth-store.js', () => ({
  useAuthStore: (
    sel: (s: { user: { id: string; displayName: string; permissions: Permission[] } }) => unknown,
  ) =>
    sel({
      user: {
        id: MOCK_ACTOR_ID,
        displayName: 'Админ',
        permissions: [Permission.CALENDAR_MANAGE_ALL],
      },
    }),
}));
vi.mock('../../../../shared/api/users-list.js', () => ({
  useActiveUsersList: () => ({ data: { items: [{ id: MOCK_ACTOR_ID, displayName: 'Админ' }] } }),
}));
vi.mock('../../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({ data: [] }),
}));
vi.mock('../../../../shared/ui/people-picker.js', () => ({
  PeoplePicker: ({
    children,
    onToggle,
  }: {
    children: ReactNode;
    onToggle: (id: string) => void;
  }) => <div onClick={() => onToggle(MOCK_ACTOR_ID)}>{children}</div>,
}));
vi.mock('../../../../shared/ui/date-time-picker.js', () => ({
  DateTimePicker: ({
    ariaLabel,
    onChange,
  }: {
    ariaLabel?: string;
    onChange: (d: Date | null) => void;
  }) => (
    <button
      type="button"
      aria-label={ariaLabel}
      onClick={() => onChange(new Date('2026-12-20T12:00:00.000Z'))}
    >
      {ariaLabel}
    </button>
  ),
}));
vi.mock('../../../../shared/calendar/calendar-api.js', () => ({
  useCreateResourceBooking: () => ({ mutateAsync: mockCreateBooking, isPending: false }),
  useUpdateResourceBooking: () => ({ mutateAsync: mockUpdateBooking, isPending: false }),
  useCheckResourceAvailability: () => ({ mutate: mockCheckAvail }),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { BookingFormDialog } from './booking-form-dialog.js';

/** Создаёт типы и ресурсы из ResourcesMockStore. */
function makeCatalog(): { types: ResourceType[]; resources: Resource[] } {
  const store = new ResourcesMockStore();
  const actor = {
    id: MOCK_ACTOR_ID,
    displayName: 'Админ',
    canManageAll: true,
    canManageWorkflow: true,
  };
  return { types: store.listTypes(actor), resources: store.listResources(actor) };
}

/** Базовая фикстура бронирования для режима редактирования. */
function makeBooking(): ResourceBooking {
  return {
    id: 'b-edit-1',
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
    holder: { id: MOCK_ACTOR_ID, displayName: 'Админ', avatarUrl: null },
    createdById: MOCK_ACTOR_ID,
    title: 'Выезд на объект',
    comment: 'Проверить фундамент',
    startsAt: '2026-12-16T07:00:00.000Z',
    endsAt: '2026-12-16T10:00:00.000Z',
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
  };
}

/** Настройка Radix-полифилов для jsdom. */
function setupJsdomPolyfills() {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => undefined;
  Element.prototype.releasePointerCapture ??= () => undefined;
  Element.prototype.scrollIntoView ??= () => undefined;
}

describe('BookingFormDialog', () => {
  const t = ui.calendar.bookingDialog;

  beforeEach(() => {
    vi.clearAllMocks();
    setupJsdomPolyfills();
  });
  afterEach(() => cleanup());

  it('создаёт серию, обрабатывает конфликт, выбирает suggestedSlot и пропускает занятые даты', async () => {
    const { types, resources } = makeCatalog();
    const onClose = vi.fn();
    const conflictErr = new ApiError(ErrorCode.RESOURCE_BOOKING_CONFLICT, 'Занято', 409, {
      conflicts: [
        {
          bookingId: 'c1',
          resourceId: MOCK_RESOURCE_IDS.skoda,
          resourceName: 'Škoda Octavia',
          startsAt: '2026-12-16T07:00:00.000Z',
          endsAt: '2026-12-16T09:00:00.000Z',
          title: 'Другая встреча',
          holderName: 'Петров',
          detailsHidden: false,
        },
      ],
      suggestedSlots: [
        {
          resourceId: MOCK_RESOURCE_IDS.transporter,
          resourceName: 'VW Transporter',
          startsAt: '2026-12-16T11:00:00.000Z',
          endsAt: '2026-12-16T12:00:00.000Z',
        },
      ],
    });
    mockCreateBooking
      .mockRejectedValueOnce(conflictErr)
      .mockRejectedValueOnce(conflictErr)
      .mockResolvedValueOnce({ createdCount: 3, skippedDates: ['2026-12-16'] });

    render(
      <BookingFormDialog
        open
        booking={null}
        prefill={{
          typeId: MOCK_RESOURCE_TYPE_IDS.vehicles,
          startsAt: '2026-12-16T07:00:00.000Z',
          endsAt: '2026-12-16T09:00:00.000Z',
        }}
        types={types}
        resources={resources}
        onClose={onClose}
      />,
    );

    fireEvent.click(screen.getAllByRole('combobox')[0]!);
    fireEvent.click(await screen.findByText(t.anyFreeOption('Автомобили')));
    fireEvent.click(screen.getAllByRole('combobox')[1]!);
    fireEvent.click(await screen.findByText(t.recurrenceDaily));
    fireEvent.click(screen.getByRole('button', { name: t.recurrenceUntilLabel }));

    fireEvent.change(screen.getByPlaceholderText(t.titlePlaceholder), {
      target: { value: 'Осмотр объекта' },
    });
    fireEvent.change(screen.getByPlaceholderText(t.commentPlaceholder), {
      target: { value: 'Взять каски' },
    });
    const switches = screen.getAllByRole('switch');
    fireEvent.click(switches[0]!);
    expect(screen.getByText(t.linkedDriveSelf)).toBeTruthy();
    fireEvent.click(switches[1]!);

    fireEvent.click(screen.getByRole('button', { name: t.submitCreate }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /VW Transporter/ }));
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: t.submitCreate }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: t.conflictSkipButton }));
    await waitFor(() =>
      expect(mockCreateBooking).toHaveBeenLastCalledWith(
        expect.objectContaining({ conflictPolicy: 'skip', hideDetails: true, withLinked: false }),
      ),
    );
  });

  it('поддерживает режим «До возврата» и редактирование существующей брони', async () => {
    const { types, resources } = makeCatalog();
    mockUpdateBooking.mockResolvedValue(makeBooking());
    const { rerender } = render(
      <BookingFormDialog
        open
        booking={null}
        prefill={{
          resourceId: MOCK_RESOURCE_IDS.laptopBim,
          startsAt: '2026-12-16T07:00:00.000Z',
          endsAt: '2026-12-16T09:00:00.000Z',
        }}
        types={types}
        resources={resources}
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('switch', { name: t.openEndedToggle }));
    expect(screen.getByText(ui.calendar.resources.openEndedBadge)).toBeTruthy();

    rerender(
      <BookingFormDialog
        open
        booking={makeBooking()}
        types={types}
        resources={resources}
        onClose={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByPlaceholderText(t.titlePlaceholder), {
      target: { value: 'Выезд (перенос)' },
    });
    fireEvent.click(screen.getByRole('button', { name: t.submitSave }));
    await waitFor(() =>
      expect(mockUpdateBooking).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'b-edit-1',
          patch: expect.objectContaining({ title: 'Выезд (перенос)' }),
        }),
      ),
    );
  });

  it('не воскрешает снятого (cancelled) водителя при редактировании брони автомобиля (#1917)', async () => {
    const { types, resources } = makeCatalog();
    mockUpdateBooking.mockResolvedValue(makeBooking());
    const bookingWithCancelledChild: ResourceBooking = {
      ...makeBooking(),
      linkedChildBooking: {
        id: 'b-driver-old',
        resourceId: MOCK_RESOURCE_IDS.driverMain,
        resourceName: 'Иванов (водитель)',
        ownerUserId: null,
        status: 'cancelled',
      },
    };

    render(
      <BookingFormDialog
        open
        booking={bookingWithCancelledChild}
        types={types}
        resources={resources}
        onClose={vi.fn()}
      />,
    );

    // Тумблер «Водители» выключен, несмотря на наличие отменённой дочерней брони.
    expect(screen.getByText(t.linkedDriveSelf)).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText(t.titlePlaceholder), {
      target: { value: 'Выезд без водителя' },
    });
    fireEvent.click(screen.getByRole('button', { name: t.submitSave }));
    await waitFor(() =>
      expect(mockUpdateBooking).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'b-edit-1',
          patch: expect.objectContaining({
            title: 'Выезд без водителя',
            withLinked: false,
            linkedResourceId: null,
          }),
        }),
      ),
    );
  });
});
