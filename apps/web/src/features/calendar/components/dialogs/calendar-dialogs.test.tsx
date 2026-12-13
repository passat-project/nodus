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

const mockCreateRes = vi.fn();
const mockUpdateRes = vi.fn();
const mockArchiveRes = vi.fn();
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
  useCreateResource: () => ({ mutateAsync: mockCreateRes, isPending: false }),
  useUpdateResource: () => ({ mutateAsync: mockUpdateRes, isPending: false }),
  useArchiveResource: () => ({ mutateAsync: mockArchiveRes, isPending: false }),
  useCreateResourceBooking: () => ({ mutateAsync: mockCreateBooking, isPending: false }),
  useUpdateResourceBooking: () => ({ mutateAsync: mockUpdateBooking, isPending: false }),
  useCheckResourceAvailability: () => ({ mutate: mockCheckAvail }),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { BookingFormDialog } from './booking-form-dialog.js';
import { ResourcePassportDialog } from './resource-passport-dialog.js';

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

describe('ResourcePassportDialog', () => {
  const t = ui.calendar.resourceDialog;

  beforeEach(() => {
    vi.clearAllMocks();
    setupJsdomPolyfills();
  });
  afterEach(() => cleanup());

  it('создаёт ресурс с пулом количества и переводит в режим ТО', async () => {
    const { types } = makeCatalog();
    const onClose = vi.fn();
    mockCreateRes.mockResolvedValue({ id: 'new-res' });
    render(
      <ResourcePassportDialog
        open
        resource={null}
        types={types}
        defaultTypeId={MOCK_RESOURCE_TYPE_IDS.equipment}
        onClose={onClose}
      />,
    );

    fireEvent.change(screen.getByPlaceholderText(t.namePlaceholder), {
      target: { value: 'Тепловизор' },
    });
    fireEvent.change(screen.getByPlaceholderText(t.subtitlePlaceholder), {
      target: { value: 'FLIR' },
    });
    fireEvent.change(screen.getByPlaceholderText(t.descriptionPlaceholder), {
      target: { value: 'Для замеров' },
    });
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '3' } });

    fireEvent.click(screen.getAllByRole('combobox')[2]!);
    fireEvent.click(await screen.findByText(ui.calendar.resources.statusMaintenance));
    expect(screen.getByText(t.maintenanceWarning)).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText(t.statusReasonPlaceholder), {
      target: { value: 'Калибровка' },
    });
    fireEvent.click(screen.getByRole('button', { name: t.unavailableUntilLabel }));

    fireEvent.click(screen.getByRole('button', { name: ui.common.save }));
    await waitFor(() =>
      expect(mockCreateRes).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Тепловизор', quantity: 3, status: 'maintenance' }),
      ),
    );
    expect(onClose).toHaveBeenCalled();
  });

  it('редактирует ресурс и обрабатывает конфликт архивации RESOURCE_HAS_ACTIVE_BOOKINGS', async () => {
    const { types, resources } = makeCatalog();
    const res = resources[0]!;
    mockUpdateRes.mockResolvedValue(res);
    mockArchiveRes
      .mockRejectedValueOnce(
        new ApiError(ErrorCode.RESOURCE_HAS_ACTIVE_BOOKINGS, 'Есть брони', 409, { activeCount: 2 }),
      )
      .mockResolvedValueOnce(res);

    render(<ResourcePassportDialog open resource={res} types={types} onClose={vi.fn()} />);
    fireEvent.change(screen.getByPlaceholderText(t.namePlaceholder), {
      target: { value: 'Зал №11 (обновлён)' },
    });
    fireEvent.click(screen.getByRole('button', { name: ui.common.save }));
    await waitFor(() => expect(mockUpdateRes).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: ui.calendar.resources.archiveResource }));
    expect(await screen.findByText(t.archiveConfirmBody(2))).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: t.archiveConfirmCancelBookings }));
    await waitFor(() =>
      expect(mockArchiveRes).toHaveBeenLastCalledWith({
        id: res.id,
        body: { cancelFutureBookings: true },
      }),
    );
  });
});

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
});
