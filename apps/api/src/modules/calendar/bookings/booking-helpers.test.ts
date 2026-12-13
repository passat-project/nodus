import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, type AttributeForm, type CreateResourceBookingBody } from '@nodus/contracts';

import {
  assertRequiredFormSlots,
  bookingConflictException,
  computeSuggestedSlots,
  datesOverlap,
  findFirstFreeSlot,
  isExclusionViolation,
  repackIntervals,
} from './booking-conflict.helpers.js';
import {
  buildBookingCreatedPayload,
  expandBookingOccurrences,
  persistBookingBatch,
  pickFreeResourcePair,
} from './booking-slot-picker.helper.js';

/** Базовые константы для тестов хелперов. */
const RES_1 = '00000000-0000-4000-8000-000000000101';
const RES_2 = '00000000-0000-4000-8000-000000000102';
const USER_ID = '00000000-0000-4000-8000-000000000001';
const FIELD_ID = '00000000-0000-4000-8000-0000000000f1';

describe('booking-conflict.helpers', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T04:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('repackIntervals раскладывает интервалы по минимальному числу дорожек (включая null)', () => {
    const t0 = new Date('2026-12-10T08:00:00.000Z');
    const t1 = new Date('2026-12-10T10:00:00.000Z');
    const t2 = new Date('2026-12-10T12:00:00.000Z');
    const res = repackIntervals([
      { id: 'b', startsAt: t1, endsAt: t2 },
      { id: 'a', startsAt: t0, endsAt: t1 },
      { id: 'c', startsAt: t0, endsAt: null },
    ]);
    expect(res.requiredLanes).toBe(2);
    expect(res.assignments).toEqual([
      { id: 'a', slotIndex: 0 },
      { id: 'c', slotIndex: 1 },
      { id: 'b', slotIndex: 0 },
    ]);
  });

  it('datesOverlap и findFirstFreeSlot корректно проверяют полуоткрытые интервалы и слоты', () => {
    const t0 = new Date('2026-12-10T08:00:00.000Z');
    const t1 = new Date('2026-12-10T10:00:00.000Z');
    const t2 = new Date('2026-12-10T12:00:00.000Z');
    expect(datesOverlap(t0, t1, t1, t2)).toBe(false);
    expect(datesOverlap(t0, t2, t1, null)).toBe(true);
    expect(datesOverlap(t0, null, t1, t2)).toBe(true);

    expect(findFirstFreeSlot(3, new Set([0, 2]))).toBe(1);
    expect(findFirstFreeSlot(2, new Set([0, 1]))).toBeNull();
  });

  it('isExclusionViolation распознаёт SQLSTATE 23P01 во всех формах Prisma', () => {
    expect(isExclusionViolation(null)).toBe(false);
    expect(isExclusionViolation({ code: 'P2002' })).toBe(false);
    expect(isExclusionViolation({ code: '23P01' })).toBe(true);
    expect(isExclusionViolation({ meta: { code: '23P01' } })).toBe(true);
    expect(
      isExclusionViolation({ meta: { driverAdapterError: { cause: { originalCode: '23P01' } } } }),
    ).toBe(true);
  });

  it('assertRequiredFormSlots отклоняет пустые обязательные поля и пропускает заполненные', () => {
    const form: AttributeForm = {
      fields: [
        { kind: 'page_break', id: 'd1', text: 'Шаг 2' },
        { fieldId: FIELD_ID, state: 'required' },
      ],
    };
    for (const bad of [undefined, null, '   ', []]) {
      expect(() =>
        assertRequiredFormSlots(form, bad === undefined ? {} : { [FIELD_ID]: bad as never }),
      ).toThrowError(expect.objectContaining({ code: ErrorCode.CUSTOM_FIELD_REQUIRED }));
    }
    expect(() => assertRequiredFormSlots(form, { [FIELD_ID]: 'Минск' })).not.toThrow();
  });

  it('computeSuggestedSlots подбирает окна в рабочие часы с учётом linkedCandidates и краевых случаев', () => {
    const start = new Date('2026-12-10T06:00:00.000Z');
    const end = new Date('2026-12-10T07:00:00.000Z');
    expect(computeSuggestedSlots({ startsAt: start, endsAt: null, candidates: [] })).toEqual([]);
    expect(
      computeSuggestedSlots({
        startsAt: start,
        endsAt: new Date('2026-12-10T05:00:00.000Z'),
        candidates: [{ id: RES_1, name: 'А', quantity: 1, busy: [] }],
      }),
    ).toEqual([]);

    const slots = computeSuggestedSlots({
      startsAt: start,
      endsAt: end,
      candidates: [
        {
          id: RES_1,
          name: 'Авто 1',
          quantity: 1,
          busy: [{ startsAt: start, endsAt: end, slotIndex: 0 }],
        },
      ],
      linkedCandidates: [
        {
          id: RES_2,
          quantity: 1,
          busy: [
            {
              startsAt: new Date('2026-12-10T06:30:00.000Z'),
              endsAt: new Date('2026-12-10T07:30:00.000Z'),
              slotIndex: 0,
            },
          ],
        },
      ],
      limit: 2,
    });
    expect(slots).toHaveLength(2);
    expect(slots[0]).toMatchObject({ resourceId: RES_1, startsAt: '2026-12-10T07:30:00.000Z' });
  });

  it('bookingConflictException формирует DomainException с skippedDates и без них', () => {
    const ex1 = bookingConflictException([], []);
    expect(ex1.code).toBe(ErrorCode.RESOURCE_BOOKING_CONFLICT);
    expect(ex1.details).toEqual({ conflicts: [], suggestedSlots: [] });

    const ex2 = bookingConflictException([], [], ['2026-12-10T08:00:00.000Z']);
    expect(ex2.details).toEqual({
      conflicts: [],
      suggestedSlots: [],
      skippedDates: ['2026-12-10T08:00:00.000Z'],
    });
  });
});

describe('booking-slot-picker.helper', () => {
  it('expandBookingOccurrences возвращает одно вхождение без recurrence и разворачивает серию', () => {
    const baseBody: CreateResourceBookingBody = {
      selection: { mode: 'resource', resourceId: RES_1 },
      title: 'Поездка',
      startsAt: '2026-12-10T08:00:00.000Z',
      endsAt: '2026-12-10T09:00:00.000Z',
    };
    expect(expandBookingOccurrences(baseBody)).toEqual([
      { startsAt: '2026-12-10T08:00:00.000Z', endsAt: '2026-12-10T09:00:00.000Z' },
    ]);

    const recurring = expandBookingOccurrences({
      ...baseBody,
      recurrence: { frequency: 'daily', interval: 1, count: 2 },
    });
    expect(recurring).toHaveLength(2);
  });

  it('pickFreeResourcePair подбирает первую доступную пару или null при занятости/недоступности', () => {
    const lockedMap = new Map([
      [
        RES_1,
        {
          id: RES_1,
          type_id: 't1',
          name: 'А1',
          quantity: 2,
          status: 'available',
          owner_user_id: USER_ID,
        },
      ],
      [
        RES_2,
        {
          id: RES_2,
          type_id: 't2',
          name: 'В1',
          quantity: 1,
          status: 'available',
          owner_user_id: null,
        },
      ],
      [
        'off',
        {
          id: 'off',
          type_id: 't1',
          name: 'Ремонт',
          quantity: 1,
          status: 'maintenance',
          owner_user_id: null,
        },
      ],
    ]);
    const picked = pickFreeResourcePair({
      primaryIds: ['off', RES_1],
      linkedIds: [RES_2],
      needLinked: true,
      lockedMap,
      usedByRes: new Map([[RES_1, new Set([0])]]),
    });
    expect(picked).toEqual({
      primary: { id: RES_1, slot: 1, ownerUserId: USER_ID },
      linked: { id: RES_2, slot: 0, ownerUserId: null },
    });

    const noLinked = pickFreeResourcePair({
      primaryIds: [RES_1],
      linkedIds: [RES_2],
      needLinked: true,
      lockedMap,
      usedByRes: new Map([[RES_2, new Set([0])]]),
    });
    expect(noLinked.linked).toBeNull();
  });

  it('persistBookingBatch создаёт серию и батчем вставляет родительские и дочерние брони', async () => {
    const repo = {
      createSeries: vi.fn().mockResolvedValue({ id: 's1' }),
      createManyBookings: vi.fn().mockResolvedValue(undefined),
    };
    const tx = { tag: 'tx' } as never;
    const occStart = new Date('2026-12-10T08:00:00.000Z');
    const occEnd = new Date('2026-12-10T09:00:00.000Z');

    const res = await persistBookingBatch(repo as never, tx, {
      body: {
        selection: { mode: 'resource', resourceId: RES_1 },
        title: '  Совещание  ',
        startsAt: occStart.toISOString(),
        endsAt: occEnd.toISOString(),
        recurrence: { frequency: 'daily', interval: 1, until: '2026-12-20T00:00:00.000Z' },
      },
      userId: USER_ID,
      holderUserId: USER_ID,
      planned: [
        {
          occStart,
          occEnd,
          primary: { id: RES_1, slot: 0, ownerUserId: USER_ID },
          linked: { id: RES_2, slot: 0, ownerUserId: null },
          status: 'pending',
        },
      ],
      preparedFields: { [FIELD_ID]: 'значение' },
    });

    expect(res.seriesId).toBeTruthy();
    expect(res.firstParentId).toBeTruthy();
    expect(repo.createSeries).toHaveBeenCalledTimes(1);
    expect(repo.createManyBookings).toHaveBeenCalledTimes(2);
  });

  it('buildBookingCreatedPayload собирает payload с linkedResourceOwnerId и approvalManagerUserIds', () => {
    const row = {
      id: 'b1',
      resourceId: RES_1,
      holderUserId: USER_ID,
      createdById: USER_ID,
      title: 'Выезд',
      startsAt: new Date('2026-12-10T08:00:00.000Z'),
      endsAt: null,
      status: 'pending',
      hideDetails: true,
      resource: { name: 'Авто', typeId: 't1', ownerUserId: 'o1' },
      linkedChildBookings: [{ status: 'pending', resource: { ownerUserId: 'o2' } }],
    };
    const payload = buildBookingCreatedPayload(row as never, {
      seriesId: 's1',
      occurrencesCount: 3,
      approvalManagerUserIds: ['m1'],
    });
    expect(payload).toMatchObject({
      bookingId: 'b1',
      seriesId: 's1',
      occurrencesCount: 3,
      resourceOwnerId: 'o1',
      linkedResourceOwnerId: 'o2',
      approvalManagerUserIds: ['m1'],
      endsAt: null,
    });
  });
});
