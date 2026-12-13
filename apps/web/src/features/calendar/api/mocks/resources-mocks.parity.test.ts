import { beforeEach, describe, expect, it } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { tripFields } from '../../../../shared/mocks/data/calendar.js';
import {
  MOCK_ACTOR_ID,
  MOCK_OTHER_USER_ID,
  MOCK_RESOURCE_IDS,
  MOCK_RESOURCE_TYPE_IDS,
  MockResourceError,
  ResourcesMockStore,
} from './resources-mock-store.js';

const ADMIN = {
  id: MOCK_ACTOR_ID,
  displayName: 'Иванов Иван',
  canManageAll: true,
  canManageWorkflow: true,
};
const COLLEAGUE = {
  id: MOCK_OTHER_USER_ID,
  displayName: 'Петров Пётр',
  canManageAll: false,
  canManageWorkflow: false,
};

describe('resources-mocks.parity: инварианты MSW-мока ресурсов (#470)', () => {
  let store: ResourcesMockStore;

  beforeEach(() => {
    store = new ResourcesMockStore();
  });

  it('ловит конфликт [10:00, 11:00), разрешает стык [11:00, 12:00) и поддерживает пул quantity=5', () => {
    store.createBooking(ADMIN, {
      selection: { mode: 'resource', resourceId: MOCK_RESOURCE_IDS.confHall11 },
      startsAt: '2026-12-20T07:00:00.000Z',
      endsAt: '2026-12-20T08:00:00.000Z',
      title: 'Планёрка',
    });

    expect(() =>
      store.createBooking(ADMIN, {
        selection: { mode: 'resource', resourceId: MOCK_RESOURCE_IDS.confHall11 },
        startsAt: '2026-12-20T07:30:00.000Z',
        endsAt: '2026-12-20T08:30:00.000Z',
        title: 'Пересечение',
      }),
    ).toThrow(MockResourceError);

    // Стык [11:00, 12:00) разрешён.
    const adjacent = store.createBooking(ADMIN, {
      selection: { mode: 'resource', resourceId: MOCK_RESOURCE_IDS.confHall11 },
      startsAt: '2026-12-20T08:00:00.000Z',
      endsAt: '2026-12-20T09:00:00.000Z',
      title: 'Стык',
    });
    expect(adjacent.createdCount).toBe(1);

    // Обогреватель (quantity=5): 5 бессрочных выдач проходят, 6-я — 409.
    for (let i = 0; i < 5; i += 1) {
      store.createBooking(ADMIN, {
        selection: { mode: 'resource', resourceId: MOCK_RESOURCE_IDS.heater },
        startsAt: '2026-12-01T06:00:00.000Z',
        endsAt: null,
        title: `Кабинет ${i + 1}`,
      });
    }
    expect(() =>
      store.createBooking(ADMIN, {
        selection: { mode: 'resource', resourceId: MOCK_RESOURCE_IDS.heater },
        startsAt: '2026-12-01T06:00:00.000Z',
        endsAt: null,
        title: 'Шестой',
      }),
    ).toThrow(MockResourceError);
  });

  it('маскирует hideDetails для посторонних и поддерживает парную бронь + skip-серию', () => {
    const paired = store.createBooking(ADMIN, {
      customFields: { [tripFields[0].id]: 'Минск' },
      selection: { mode: 'resource', resourceId: MOCK_RESOURCE_IDS.skoda },
      startsAt: '2026-12-21T07:00:00.000Z',
      endsAt: '2026-12-21T09:00:00.000Z',
      withLinked: true,
      title: 'Секретный выезд',
      hideDetails: true,
    });
    expect(paired.booking.linkedChildBooking?.resourceId).toBe(MOCK_RESOURCE_IDS.driverMain);
    // Для постороннего детали скрыты.
    const asOther = store.getBooking(COLLEAGUE, paired.booking.id);
    expect(asOther.detailsHidden).toBe(true);
    expect(asOther.title).toBeNull();

    // Повторяющаяся бронь с конфликтом в первую дату и conflictPolicy='skip'.
    const series = store.createBooking(ADMIN, {
      customFields: { [tripFields[0].id]: 'Минск' },
      selection: { mode: 'resource', resourceId: MOCK_RESOURCE_IDS.skoda },
      startsAt: '2026-12-21T07:00:00.000Z',
      endsAt: '2026-12-21T09:00:00.000Z',
      title: 'Еженедельно',
      recurrence: { frequency: 'weekly', interval: 1, count: 3 },
      conflictPolicy: 'skip',
    });
    expect(series.createdCount).toBe(2);
    expect(series.skippedDates).toHaveLength(1);
  });

  it('отклоняет пустое обязательное поле формы кодом CUSTOM_FIELD_REQUIRED и закрывает возвратом', () => {
    const fieldId = '47000000-0000-4000-8000-000000009999';
    store.updateType(ADMIN, MOCK_RESOURCE_TYPE_IDS.vehicles, {
      form: { fields: [{ fieldId, state: 'required', label: null, width: 'full' }] },
    });
    try {
      store.createBooking(ADMIN, {
        selection: { mode: 'resource', resourceId: MOCK_RESOURCE_IDS.transporter },
        startsAt: '2026-12-22T07:00:00.000Z',
        endsAt: '2026-12-22T08:00:00.000Z',
        title: 'Без адреса',
      });
      expect.unreachable('должно упасть');
    } catch (e) {
      expect((e as MockResourceError).code).toBe(ErrorCode.CUSTOM_FIELD_REQUIRED);
    }

    const open = store.createBooking(ADMIN, {
      selection: { mode: 'resource', resourceId: MOCK_RESOURCE_IDS.laptopBim },
      startsAt: '2026-01-01T06:00:00.000Z',
      endsAt: null,
      title: 'Выдан на объект',
    });
    const returned = store.returnBooking(ADMIN, open.booking.id);
    expect(returned.status).toBe('returned');
    expect(returned.endsAt).not.toBeNull();
  });
});
