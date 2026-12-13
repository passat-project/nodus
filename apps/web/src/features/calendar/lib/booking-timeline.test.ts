import { describe, expect, it } from 'vitest';

import { buildTimeline } from '../../../shared/ui/timeline/timeline-scale.js';
import {
  MOCK_ACTOR_ID,
  MOCK_RESOURCE_IDS,
  MOCK_RESOURCE_TYPE_IDS,
  ResourcesMockStore,
} from '../api/mocks/resources-mock-store.js';
import {
  buildResourceTimelineGroups,
  isoToMinskParts,
  minskDateTimeToIso,
} from './booking-timeline.js';

const ADMIN = {
  id: MOCK_ACTOR_ID,
  displayName: 'Администратор',
  canManageAll: true,
  canManageWorkflow: true,
};

describe('booking-timeline — преобразование часового пояса и раскладка Ганта (#470)', () => {
  it('корректно преобразует ISO ↔ Europe/Minsk (UTC+3)', () => {
    const iso = minskDateTimeToIso('2026-12-15', '10:30');
    expect(iso).toBe('2026-12-15T07:30:00.000Z');
    expect(isoToMinskParts(iso)).toEqual({ date: '2026-12-15', time: '10:30' });
  });

  it('раскладывает типы, ресурсы и пул quantity > 1 по дорожкам slotIndex', () => {
    const store = new ResourcesMockStore();
    const types = store.listTypes(ADMIN);
    const resources = store.listResources(ADMIN);
    const timeline = buildTimeline('week', '2026-12-15');

    // Создаём 2 одновременные брони на пул «Обогреватель» (quantity = 5)
    const b1 = store.createBooking(ADMIN, {
      selection: { mode: 'resource', resourceId: MOCK_RESOURCE_IDS.heater },
      startsAt: minskDateTimeToIso('2026-12-15', '09:00'),
      endsAt: minskDateTimeToIso('2026-12-15', '18:00'),
      title: 'Объект А',
      withLinked: false,
      hideDetails: false,
      customFields: {},
      conflictPolicy: 'fail',
    }).booking;
    const b2 = store.createBooking(ADMIN, {
      selection: { mode: 'resource', resourceId: MOCK_RESOURCE_IDS.heater },
      startsAt: minskDateTimeToIso('2026-12-15', '10:00'),
      endsAt: null, // бессрочная выдача
      title: 'Объект Б',
      withLinked: false,
      hideDetails: false,
      customFields: {},
      conflictPolicy: 'fail',
    }).booking;

    const groups = buildResourceTimelineGroups({
      types,
      resources,
      bookings: [b1, b2],
      timeline,
      today: '2026-12-15',
      selectedTypeId: MOCK_RESOURCE_TYPE_IDS.equipment,
    });

    expect(groups).toHaveLength(1);
    const heaterRow = groups[0]!.rows.find((r) => r.resource.id === MOCK_RESOURCE_IDS.heater)!;
    expect(heaterRow.bars).toHaveLength(2);
    expect(heaterRow.bars[0]!.lane).toBe(0);
    expect(heaterRow.bars[1]!.lane).toBe(1);
    expect(heaterRow.bars[1]!.bar.openEnded).toBe(true);
    expect(heaterRow.laneCount).toBe(2);
  });

  it('игнорирует отменённые и отклонённые брони', () => {
    const store = new ResourcesMockStore();
    const types = store.listTypes(ADMIN);
    const resources = store.listResources(ADMIN);
    const timeline = buildTimeline('day', '2026-12-15');
    const created = store.createBooking(ADMIN, {
      selection: { mode: 'resource', resourceId: MOCK_RESOURCE_IDS.confHall11 },
      startsAt: minskDateTimeToIso('2026-12-15', '09:00'),
      endsAt: minskDateTimeToIso('2026-12-15', '10:00'),
      title: 'Отменённая встреча',
      withLinked: false,
      hideDetails: false,
      customFields: {},
      conflictPolicy: 'fail',
    }).booking;
    const cancelled = store.cancelBooking(ADMIN, created.id);

    const groups = buildResourceTimelineGroups({
      types,
      resources,
      bookings: [cancelled],
      timeline,
      today: '2026-12-15',
      selectedTypeId: MOCK_RESOURCE_TYPE_IDS.meetingRooms,
    });

    const roomRow = groups[0]!.rows.find((r) => r.resource.id === MOCK_RESOURCE_IDS.confHall11)!;
    expect(roomRow.bars).toHaveLength(0);
  });

  it('в масштабе «День» раскладывает непересекающиеся брони ресурса в одну дорожку lane=0', () => {
    const store = new ResourcesMockStore();
    const types = store.listTypes(ADMIN);
    const resources = store.listResources(ADMIN);
    const timeline = buildTimeline('day', '2026-12-16');

    const b1 = store.createBooking(ADMIN, {
      selection: { mode: 'resource', resourceId: MOCK_RESOURCE_IDS.confHall11 },
      startsAt: minskDateTimeToIso('2026-12-16', '09:00'),
      endsAt: minskDateTimeToIso('2026-12-16', '10:00'),
      title: 'Утренняя планёрка',
    }).booking;
    const b2 = store.createBooking(ADMIN, {
      selection: { mode: 'resource', resourceId: MOCK_RESOURCE_IDS.confHall11 },
      startsAt: minskDateTimeToIso('2026-12-16', '10:00'),
      endsAt: minskDateTimeToIso('2026-12-16', '11:30'),
      title: 'Встреча встык',
    }).booking;
    const b3 = store.createBooking(ADMIN, {
      selection: { mode: 'resource', resourceId: MOCK_RESOURCE_IDS.confHall11 },
      startsAt: minskDateTimeToIso('2026-12-16', '14:00'),
      endsAt: minskDateTimeToIso('2026-12-16', '15:00'),
      title: 'Дневное совещание',
    }).booking;

    const groups = buildResourceTimelineGroups({
      types,
      resources,
      bookings: [b1, b2, b3],
      timeline,
      today: '2026-12-16',
      selectedTypeId: MOCK_RESOURCE_TYPE_IDS.meetingRooms,
    });
    const roomRow = groups[0]!.rows.find((r) => r.resource.id === MOCK_RESOURCE_IDS.confHall11)!;
    expect(roomRow.bars).toHaveLength(3);
    expect(roomRow.laneCount).toBe(1);
    expect(roomRow.bars.every((bar) => bar.lane === 0)).toBe(true);
  });
});
