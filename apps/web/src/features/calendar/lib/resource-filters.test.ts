import { describe, expect, it } from 'vitest';
import type { Resource, ResourceBooking, ResourceType } from '@nodus/contracts';

import {
  filterResourcesAndBookings,
  normalizeResourceFilterTree,
  parseResourceFilterState,
  resourceFilters,
  resourcePresets,
} from './resource-filters.js';

const TYPE_ROOMS: ResourceType = {
  id: 'type-rooms',
  code: 'meeting_rooms',
  customizedAt: null,
  catalogRevision: 0,
  name: 'Переговорные',
  icon: 'door-open',
  color: 'emerald',
  defaultScale: 'day',
  allowOpenEnded: false,
  allowQuantityPool: false,
  requiresApproval: false,
  linkedResourceTypeId: null,
  linkedResourceOptional: true,
  access: {
    book: { mode: 'all', roleIds: [], departmentIds: [], userIds: [] },
    manageResources: { mode: 'restricted', roleIds: [], departmentIds: [], userIds: [] },
  },
  form: { fields: [] },
  viewer: { canBook: true, canManageResources: true },
  resourcesCount: 1,
  sortOrder: 0,
  archivedAt: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

const TYPE_CARS: ResourceType = {
  ...TYPE_ROOMS,
  id: 'type-cars',
  code: 'cars',
  name: 'Автомобили',
  requiresApproval: true,
};

const RES_ROOM: Resource = {
  id: 'res-room',
  typeId: 'type-rooms',
  name: 'Переговорная 402',
  subtitle: '4 этаж, экран',
  description: null,
  color: null,
  quantity: 1,
  availableNow: 1,
  activeBookingsCount: 0,
  ownerUserId: null,
  owner: null,
  status: 'available',
  statusReason: null,
  unavailableUntil: null,
  sortOrder: 0,
  canManage: true,
  archivedAt: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

const RES_CAR: Resource = {
  ...RES_ROOM,
  id: 'res-car',
  typeId: 'type-cars',
  name: 'Skoda Octavia',
  subtitle: '4210 AB-7',
  ownerUserId: 'u-aho',
  owner: { id: 'u-aho', displayName: 'Смирнов Алексей', avatarUrl: null },
};

const BOOKING_PUBLIC: ResourceBooking = {
  id: 'b-1',
  resourceId: 'res-car',
  resourceName: 'Skoda Octavia',
  resourceTypeId: 'type-cars',
  resourceColor: 'emerald',
  slotIndex: 0,
  seriesId: null,
  eventId: null,
  linkedParentBookingId: null,
  linkedChildBooking: null,
  linkedParentBooking: null,
  holderUserId: 'u-emp',
  holder: { id: 'u-emp', displayName: 'Петров Иван', avatarUrl: null },
  createdById: 'u-emp',
  title: 'Выезд на объект Северный',
  comment: 'Документация АР',
  startsAt: '2026-12-15T06:00:00.000Z',
  endsAt: '2026-12-15T09:00:00.000Z',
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
  permissions: { canEdit: true, canCancel: true, canDecide: true, canReturn: false },
  createdAt: '2026-12-14T06:00:00.000Z',
  updatedAt: '2026-12-14T06:00:00.000Z',
};

const BOOKING_SECRET: ResourceBooking = {
  ...BOOKING_PUBLIC,
  id: 'b-secret',
  resourceId: 'res-room',
  resourceName: 'Переговорная 402',
  resourceTypeId: 'type-rooms',
  title: 'Секретный тендер',
  comment: 'Конфиденциально',
  status: 'confirmed',
  hideDetails: true,
  detailsHidden: true,
};

describe('resource-filters (#1495)', () => {
  it('формирует пресеты и поля фильтра с учётом showDriverPreset и ответственных', () => {
    expect(resourcePresets(false).map((p) => p.id)).toEqual(['all', 'my_bookings']);
    expect(resourcePresets(true).map((p) => p.id)).toEqual(['all', 'my_bookings', 'my_trips']);

    const defs = resourceFilters({
      types: [TYPE_ROOMS, TYPE_CARS],
      resources: [RES_ROOM, RES_CAR],
      showDriverPreset: true,
    });
    expect(defs.map((d) => d.id)).toEqual(['typeId', 'scope', 'status', 'ownerUserId']);
    expect(
      parseResourceFilterState({ typeId: 'type-cars', scope: 'my_trips', status: 'pending' }),
    ).toEqual({
      typeId: 'type-cars',
      preset: 'my_trips',
      status: 'pending',
      ownerUserId: null,
    });
  });

  it('фильтрует по статусу, ответственному и тексту, не сливая скрытые поля при detailsHidden', () => {
    const byOwner = filterResourcesAndBookings({
      types: [TYPE_ROOMS, TYPE_CARS],
      resources: [RES_ROOM, RES_CAR],
      bookings: [BOOKING_PUBLIC, BOOKING_SECRET],
      query: '',
      typeId: null,
      status: null,
      ownerUserId: 'u-aho',
    });
    expect(byOwner.resources.map((r) => r.id)).toEqual(['res-car']);
    expect(byOwner.bookings.map((b) => b.id)).toEqual(['b-1']);

    const byStatus = filterResourcesAndBookings({
      types: [TYPE_ROOMS, TYPE_CARS],
      resources: [RES_ROOM, RES_CAR],
      bookings: [BOOKING_PUBLIC, BOOKING_SECRET],
      query: '',
      typeId: null,
      status: 'pending',
      ownerUserId: null,
    });
    expect(byStatus.resources.map((r) => r.id)).toEqual(['res-car']);
    expect(byStatus.bookings.map((b) => b.id)).toEqual(['b-1']);

    // Поиск по открытой теме брони находит ресурс и бронь.
    const byBookingTitle = filterResourcesAndBookings({
      types: [TYPE_ROOMS, TYPE_CARS],
      resources: [RES_ROOM, RES_CAR],
      bookings: [BOOKING_PUBLIC, BOOKING_SECRET],
      query: 'северный',
      typeId: null,
      status: null,
      ownerUserId: null,
    });
    expect(byBookingTitle.resources.map((r) => r.id)).toEqual(['res-car']);
    expect(byBookingTitle.bookings.map((b) => b.id)).toEqual(['b-1']);

    // Поиск по скрытой теме/комментарию (`detailsHidden: true`) НЕ раскрывает запись.
    const byHiddenSecret = filterResourcesAndBookings({
      types: [TYPE_ROOMS, TYPE_CARS],
      resources: [RES_ROOM, RES_CAR],
      bookings: [BOOKING_PUBLIC, BOOKING_SECRET],
      query: 'тендер',
      typeId: null,
      status: null,
      ownerUserId: null,
    });
    expect(byHiddenSecret.resources).toEqual([]);
    expect(byHiddenSecret.bookings).toEqual([]);
  });

  it('поддерживает автосмену раскладки при пустом прямом результате и не раскрывает detailsHidden (#1807)', () => {
    // «ctdthysq» -> «северный» (открытая тема брони)
    const byBookingFlipped = filterResourcesAndBookings({
      types: [TYPE_ROOMS, TYPE_CARS],
      resources: [RES_ROOM, RES_CAR],
      bookings: [BOOKING_PUBLIC, BOOKING_SECRET],
      query: 'ctdthysq',
      typeId: null,
      status: null,
      ownerUserId: null,
    });
    expect(byBookingFlipped.resources.map((r) => r.id)).toEqual(['res-car']);
    expect(byBookingFlipped.bookings.map((b) => b.id)).toEqual(['b-1']);

    // «gthtujdjhyfz» -> «переговорная» (название ресурса)
    const byResourceFlipped = filterResourcesAndBookings({
      types: [TYPE_ROOMS, TYPE_CARS],
      resources: [RES_ROOM, RES_CAR],
      bookings: [BOOKING_PUBLIC, BOOKING_SECRET],
      query: 'gthtujdjhyfz',
      typeId: null,
      status: null,
      ownerUserId: null,
    });
    expect(byResourceFlipped.resources.map((r) => r.id)).toEqual(['res-room']);

    // «ntylth» -> «тендер» (скрытое поле при detailsHidden: true не должно находиться)
    const byHiddenFlipped = filterResourcesAndBookings({
      types: [TYPE_ROOMS, TYPE_CARS],
      resources: [RES_ROOM, RES_CAR],
      bookings: [BOOKING_PUBLIC, BOOKING_SECRET],
      query: 'ntylth',
      typeId: null,
      status: null,
      ownerUserId: null,
    });
    expect(byHiddenFlipped.resources).toEqual([]);
    expect(byHiddenFlipped.bookings).toEqual([]);
  });

  it('normalizeResourceFilterTree сохраняет status=open_ended и приводит булевые поля (#1919)', () => {
    const tree = normalizeResourceFilterTree({
      kind: 'group',
      logic: 'and',
      items: [
        { kind: 'rule', field: 'status', op: 'in', value: ['open_ended'] },
        { kind: 'rule', field: 'linkedToMeeting', op: 'eq', value: 'false' },
      ],
    });
    expect(tree).toEqual({
      kind: 'group',
      logic: 'and',
      items: [
        { kind: 'rule', field: 'status', op: 'in', value: ['open_ended'] },
        { kind: 'rule', field: 'linkedToMeeting', op: 'eq', value: false },
      ],
    });
  });
});
