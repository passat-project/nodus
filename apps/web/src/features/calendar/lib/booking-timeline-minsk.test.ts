import { describe, expect, it } from 'vitest';
import type { ResourceBooking } from '@nodus/contracts';

import { buildTimeline } from '../../../shared/ui/timeline/timeline-scale.js';
import {
  MOCK_ACTOR_ID,
  MOCK_RESOURCE_IDS,
  MOCK_RESOURCE_TYPE_IDS,
  ResourcesMockStore,
} from '../api/mocks/resources-mock-store.js';
import {
  buildCreateBookingPayload,
  buildInitialDraft,
  buildUpdateBookingPayload,
  LINKED_ANY,
} from '../components/dialogs/booking-form-draft.js';
import {
  buildResourceTimelineGroups,
  formatBookingBarPeriod,
  formatMinskDateTimeShort,
  minskDateTimeToIso,
  minskLocalIsoDay,
  minskPickerDate,
  minskPickerIso,
} from './booking-timeline.js';
import { eventPeriod } from './meeting-calendar.js';

const ADMIN = {
  id: MOCK_ACTOR_ID,
  displayName: 'Администратор',
  canManageAll: true,
  canManageWorkflow: true,
};

/** Создаёт две последовательные брони одного дня на пуловый ресурс (обе получают `slotIndex = 0`). */
function createSequentialPoolBookings(
  store: ResourcesMockStore,
): [ResourceBooking, ResourceBooking] {
  const first = store.createBooking(ADMIN, {
    selection: { mode: 'resource', resourceId: MOCK_RESOURCE_IDS.heater },
    startsAt: minskDateTimeToIso('2026-12-16', '09:00'),
    endsAt: minskDateTimeToIso('2026-12-16', '11:00'),
    title: 'Утренняя выдача',
    withLinked: false,
    hideDetails: false,
    customFields: {},
    conflictPolicy: 'fail',
  }).booking;
  const second = store.createBooking(ADMIN, {
    selection: { mode: 'resource', resourceId: MOCK_RESOURCE_IDS.heater },
    startsAt: minskDateTimeToIso('2026-12-16', '13:00'),
    endsAt: minskDateTimeToIso('2026-12-16', '15:00'),
    title: 'Дневная выдача',
    withLinked: false,
    hideDetails: false,
    customFields: {},
    conflictPolicy: 'fail',
  }).booking;
  return [first, second];
}

describe('Календарь ресурсов: пояс Europe/Minsk, серии и дорожки пула', () => {
  it('buildCreateBookingPayload сериализует recurrenceUntil как 23:59 Минска (T20:59:00.000Z)', () => {
    const startsAt = new Date(2026, 11, 15, 9, 30, 0, 0);
    const endsAt = new Date(2026, 11, 15, 11, 0, 0, 0);
    const recurrenceUntil = new Date(2026, 11, 25, 0, 0, 0, 0);

    const payload = buildCreateBookingPayload({
      draft: {
        selectionKey: MOCK_RESOURCE_IDS.confHall11,
        startsAt,
        endsAt,
        openEnded: false,
        recurrenceFreq: 'weekly',
        recurrenceUntil,
        withLinked: false,
        linkedResourceId: LINKED_ANY,
        holderUserId: MOCK_ACTOR_ID,
        title: 'Еженедельная планёрка',
        comment: '',
        hideDetails: false,
        customFields: {},
        customFieldRefs: [],
      },
      selection: { mode: 'resource', resourceId: MOCK_RESOURCE_IDS.confHall11 },
      selectedType: null,
      effectiveOpenEnded: false,
      effectiveWithLinked: false,
      canPickHolder: false,
      meId: MOCK_ACTOR_ID,
      conflictPolicy: 'fail',
    });

    expect(payload.startsAt).toBe('2026-12-15T06:30:00.000Z');
    expect(payload.endsAt).toBe('2026-12-15T08:00:00.000Z');
    expect(payload.recurrence).toEqual({
      frequency: 'weekly',
      interval: 1,
      until: '2026-12-25T20:59:00.000Z',
    });
  });

  it('minskPickerDate / minskPickerIso и formatMinskDateTimeShort стабильны для граничных времён суток', () => {
    // 2026-12-15 00:15 Минска = 2026-12-14 21:15 UTC; 23:45 Минска = 20:45 UTC.
    const nightIso = '2026-12-14T21:15:00.000Z';
    const eveningIso = '2026-12-15T20:45:00.000Z';

    const nightPicker = minskPickerDate(nightIso);
    expect(minskLocalIsoDay(nightPicker)).toBe('2026-12-15');
    expect(nightPicker.getHours()).toBe(0);
    expect(nightPicker.getMinutes()).toBe(15);
    expect(minskPickerIso(nightPicker)).toBe(nightIso);

    const eveningPicker = minskPickerDate(eveningIso);
    expect(minskLocalIsoDay(eveningPicker)).toBe('2026-12-15');
    expect(eveningPicker.getHours()).toBe(23);
    expect(eveningPicker.getMinutes()).toBe(45);
    expect(minskPickerIso(eveningPicker)).toBe(eveningIso);

    expect(formatMinskDateTimeShort(nightIso)).toBe('15.12.2026, 00:15');
    expect(formatMinskDateTimeShort(eveningIso)).toBe('15.12.2026, 23:45');
    expect(formatMinskDateTimeShort('invalid-date')).toBe('');
  });

  it('formatBookingBarPeriod и eventPeriod показывают год ДД.ММ.ГГГГ, если дата в другом году (#2078)', () => {
    const now2026 = new Date('2026-12-31T10:00:00.000Z');
    const sameYear = formatBookingBarPeriod(
      '2026-12-31T07:00:00.000Z',
      '2026-12-31T09:00:00.000Z',
      now2026,
    );
    expect(sameYear.full).toBe('31 дек, 10:00–12:00');

    const crossYear = formatBookingBarPeriod(
      '2026-12-31T07:00:00.000Z',
      '2027-01-05T09:00:00.000Z',
      now2026,
    );
    expect(crossYear.compact).toBe('31 дек–05.01.2027');
    expect(crossYear.full).toBe('31 дек 10:00 – 05.01.2027 12:00');

    const nextYearOpenEnded = formatBookingBarPeriod('2027-01-10T07:00:00.000Z', null, now2026);
    expect(nextYearOpenEnded.full).toContain('10.01.2027');

    const multiDayMeeting = eventPeriod(
      {
        startsAt: '2026-12-31T07:00:00.000Z',
        endsAt: '2027-01-02T09:00:00.000Z',
        allDay: false,
      },
      now2026,
    );
    expect(multiDayMeeting).toContain('31 дек');
    expect(multiDayMeeting).toContain('02.01.2027');
  });

  it('buildInitialDraft и buildUpdateBookingPayload сохраняют минские часы без сдвига', () => {
    const store = new ResourcesMockStore();
    const resources = store.listResources(ADMIN);
    const created = store.createBooking(ADMIN, {
      selection: { mode: 'resource', resourceId: MOCK_RESOURCE_IDS.confHall11 },
      startsAt: '2026-12-14T21:30:00.000Z', // 2026-12-15 00:30 Минска
      endsAt: '2026-12-14T22:30:00.000Z', // 2026-12-15 01:30 Минска
      title: 'Ночное окно',
    }).booking;

    const draft = buildInitialDraft(created, null, resources, MOCK_ACTOR_ID);
    expect(draft.startsAt?.getHours()).toBe(0);
    expect(draft.startsAt?.getMinutes()).toBe(30);
    expect(draft.endsAt?.getHours()).toBe(1);
    expect(draft.endsAt?.getMinutes()).toBe(30);

    const patch = buildUpdateBookingPayload({
      booking: created,
      draft,
      selection: { mode: 'resource', resourceId: created.resourceId },
      selectedType: null,
      hasLinkedType: false,
      effectiveOpenEnded: false,
      effectiveWithLinked: false,
    });
    expect(patch.startsAt).toBe('2026-12-14T21:30:00.000Z');
    expect(patch.endsAt).toBe('2026-12-14T22:30:00.000Z');
  });

  it('пуловый ресурс (quantity > 1) использует slotIndex в масштабе «День»', () => {
    const store = new ResourcesMockStore();
    const types = store.listTypes(ADMIN);
    const resources = store.listResources(ADMIN);
    const [first, second] = createSequentialPoolBookings(store);
    const parallel = store.createBooking(ADMIN, {
      selection: { mode: 'resource', resourceId: MOCK_RESOURCE_IDS.heater },
      startsAt: minskDateTimeToIso('2026-12-16', '09:30'),
      endsAt: minskDateTimeToIso('2026-12-16', '10:30'),
      title: 'Параллельная выдача',
      withLinked: false,
      hideDetails: false,
      customFields: {},
      conflictPolicy: 'fail',
    }).booking;

    expect(first.slotIndex).toBe(0);
    expect(second.slotIndex).toBe(0);
    expect(parallel.slotIndex).toBe(1);

    const dayGroups = buildResourceTimelineGroups({
      types,
      resources,
      bookings: [first, second, parallel],
      timeline: buildTimeline('day', '2026-12-16'),
      today: '2026-12-16',
      selectedTypeId: MOCK_RESOURCE_TYPE_IDS.equipment,
    });
    const heaterRow = dayGroups[0]!.rows.find((r) => r.resource.id === MOCK_RESOURCE_IDS.heater)!;
    const laneById = new Map(heaterRow.bars.map((b) => [b.booking.id, b.lane]));

    // В масштабе «День» обе последовательные брони с `slotIndex: 0` остаются на дорожке 0, а параллельная на 1.
    expect(laneById.get(first.id)).toBe(0);
    expect(laneById.get(second.id)).toBe(0);
    expect(laneById.get(parallel.id)).toBe(1);
    expect(heaterRow.laneCount).toBe(2);
  });

  it('пуловый ресурс (quantity > 1) разводит последовательные брони одного дня через assignLanes в «Неделя» и «Месяц»', () => {
    const store = new ResourcesMockStore();
    const types = store.listTypes(ADMIN);
    const resources = store.listResources(ADMIN);
    const [first, second] = createSequentialPoolBookings(store);

    expect(first.slotIndex).toBe(0);
    expect(second.slotIndex).toBe(0);

    for (const scale of ['week', 'month'] as const) {
      const groups = buildResourceTimelineGroups({
        types,
        resources,
        bookings: [first, second],
        timeline: buildTimeline(scale, '2026-12-16'),
        today: '2026-12-16',
        selectedTypeId: MOCK_RESOURCE_TYPE_IDS.equipment,
      });
      const heaterRow = groups[0]!.rows.find((r) => r.resource.id === MOCK_RESOURCE_IDS.heater)!;
      const lanes = heaterRow.bars.map((b) => b.lane).sort((a, b) => a - b);

      // Обе брони занимают одну колонку дня, поэтому без assignLanes они бы перекрыли друг друга на lane=0.
      expect(lanes).toEqual([0, 1]);
      expect(heaterRow.laneCount).toBe(2);
    }
  });
});
