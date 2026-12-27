import { describe, expect, it, vi } from 'vitest';
import type { AuthUser, FilterGroup, ResourceBooking } from '@nodus/contracts';

import type { SavedViewReader } from '../views/ports/saved-view-reader.port.js';
import {
  BOOKING_FILTER_EVAL_SPEC,
  bookingFilterTarget,
  resolveCalendarFilterContext,
} from './calendar-filter.helper.js';

const USER: AuthUser = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'u@nodus.local',
  displayName: 'Сотрудник',
  permissions: [],
};

function makeBooking(overrides: Partial<ResourceBooking>): ResourceBooking {
  return {
    id: '00000000-0000-4000-8000-000000000101',
    resourceId: '00000000-0000-4000-8000-000000000201',
    resourceName: 'Ноутбук BIM-01',
    resourceTypeId: '00000000-0000-4000-8000-000000000301',
    resourceColor: 'blue',
    slotIndex: 0,
    seriesId: null,
    eventId: null,
    linkedParentBookingId: null,
    linkedChildBooking: null,
    linkedParentBooking: null,
    holderUserId: USER.id,
    holder: { id: USER.id, displayName: USER.displayName, avatarUrl: null },
    createdById: USER.id,
    title: 'Выезд на стройплощадку',
    comment: null,
    startsAt: '2026-12-20T06:00:00.000Z',
    endsAt: '2026-12-20T15:00:00.000Z',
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
    createdAt: '2026-12-20T05:00:00.000Z',
    updatedAt: '2026-12-20T05:00:00.000Z',
    ...overrides,
  };
}

/** Юнит-тесты `calendar-filter.helper`: единообразная фильтрация `status = 'open_ended'` (#1919). */
describe('calendar-filter.helper: статус «До возврата» (open_ended, #1919)', () => {
  const openEnded = bookingFilterTarget(
    makeBooking({ id: 'b-open', status: 'confirmed', endsAt: null }),
  );
  const regular = bookingFilterTarget(makeBooking({ id: 'b-reg', status: 'confirmed' }));
  const pending = bookingFilterTarget(
    makeBooking({ id: 'b-pend', status: 'pending', endsAt: null }),
  );

  it('сохранённый фильтр viewId с status = open_ended и in [open_ended] возвращает только активные выдачи «До возврата»', async () => {
    const savedTree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: 'status', op: 'eq', value: 'open_ended' }],
    };
    const savedViews = {
      resolveFilterTree: vi.fn().mockResolvedValue(savedTree),
    } as unknown as SavedViewReader;

    const ctx = await resolveCalendarFilterContext({
      entity: 'resource_booking',
      viewId: '00000000-0000-4000-8000-000000000999',
      user: USER,
      savedViews,
    });
    expect(ctx).not.toBeNull();
    expect(ctx!.matches(openEnded, BOOKING_FILTER_EVAL_SPEC)).toBe(true);
    expect(ctx!.matches(regular, BOOKING_FILTER_EVAL_SPEC)).toBe(false);
    expect(ctx!.matches(pending, BOOKING_FILTER_EVAL_SPEC)).toBe(false);

    // Расширенный фильтр «Статус → В списке → До возврата» (`in: ['open_ended']`).
    const inCtx = await resolveCalendarFilterContext({
      entity: 'resource_booking',
      filterTree: {
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'status', op: 'in', value: ['open_ended'] }],
      },
      user: USER,
    });
    expect(inCtx!.matches(openEnded, BOOKING_FILTER_EVAL_SPEC)).toBe(true);
    expect(inCtx!.matches(regular, BOOKING_FILTER_EVAL_SPEC)).toBe(false);
    expect(inCtx!.matches(pending, BOOKING_FILTER_EVAL_SPEC)).toBe(false);
  });

  it('операторы ne/not_in для open_ended и eq для confirmed работают согласованно', async () => {
    const neCtx = await resolveCalendarFilterContext({
      entity: 'resource_booking',
      filterTree: {
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'status', op: 'not_in', value: ['open_ended'] }],
      },
      user: USER,
    });
    expect(neCtx!.matches(openEnded, BOOKING_FILTER_EVAL_SPEC)).toBe(false);
    expect(neCtx!.matches(regular, BOOKING_FILTER_EVAL_SPEC)).toBe(true);
    expect(neCtx!.matches(pending, BOOKING_FILTER_EVAL_SPEC)).toBe(true);

    const confirmedCtx = await resolveCalendarFilterContext({
      entity: 'resource_booking',
      filterTree: {
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'status', op: 'eq', value: 'confirmed' }],
      },
      user: USER,
    });
    expect(confirmedCtx!.matches(openEnded, BOOKING_FILTER_EVAL_SPEC)).toBe(true);
    expect(confirmedCtx!.matches(regular, BOOKING_FILTER_EVAL_SPEC)).toBe(true);
    expect(confirmedCtx!.matches(pending, BOOKING_FILTER_EVAL_SPEC)).toBe(false);
  });
});
