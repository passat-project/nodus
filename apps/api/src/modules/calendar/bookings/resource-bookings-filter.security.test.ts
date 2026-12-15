import { describe, expect, it } from 'vitest';
import { ErrorCode, type FilterGroup } from '@nodus/contracts';

import {
  CF_PURPOSE,
  createBookingTestService,
  DEPT_ID,
  FROM,
  HOLDER_ID,
  makeBookingRow,
  makeBookingTestUser,
  MANAGER_ID,
  OWNER_ID,
  RES_1,
  RES_2,
  restrictedTypeAccess,
  STRANGER_ID,
  TO,
  TYPE_2_ID,
  TYPE_ID,
  VIEW_ID,
} from './resource-bookings-filter.test-kit.js';

describe('ResourceBookingsService filterTree/viewId (Контур Б, zero-oracle I-F4, #1319)', () => {
  it('zero-oracle при detailsHidden: true — title/cf.*/linkedToMeeting возвращают 0 строк обычному сотруднику и видны владельцу/управляющему', async () => {
    const secretRow = makeBookingRow('00000000-0000-4000-8000-000000001001');
    const { service } = createBookingTestService([secretRow]);

    const stranger = makeBookingTestUser(STRANGER_ID);
    const owner = makeBookingTestUser(OWNER_ID);
    const manager = makeBookingTestUser(MANAGER_ID);

    // Без фильтра обычный сотрудник видит факт занятости, но с замаскированными полями.
    const raw = await service.list(stranger, { from: FROM, to: TO });
    expect(raw.items).toHaveLength(1);
    expect(raw.items[0]).toMatchObject({
      detailsHidden: true,
      title: null,
      customFields: {},
      eventId: null,
    });

    const titleTree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: 'title', op: 'contains', value: 'Секрет' }],
    };
    const cfTree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: `cf.${CF_PURPOSE}`, op: 'eq', value: 'VIP-клиент' }],
    };
    const meetingTree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: 'linkedToMeeting', op: 'eq', value: true }],
    };

    // Обычный сотрудник не может пробить приватную бронь подбором текста, cf.* или связи со встречей.
    expect(
      (await service.list(stranger, { from: FROM, to: TO, filterTree: titleTree })).items,
    ).toEqual([]);
    expect(
      (await service.list(stranger, { from: FROM, to: TO, filterTree: cfTree })).items,
    ).toEqual([]);
    expect(
      (await service.list(stranger, { from: FROM, to: TO, filterTree: meetingTree })).items,
    ).toEqual([]);

    // Владелец ресурса и управляющий типом ресурса видят детали и находят бронь по тем же фильтрам.
    for (const privileged of [owner, manager]) {
      const byTitle = await service.list(privileged, { from: FROM, to: TO, filterTree: titleTree });
      expect(byTitle.items).toHaveLength(1);
      expect(byTitle.items[0]).toMatchObject({
        id: secretRow.id,
        detailsHidden: false,
        title: 'Секрет поездки на объект Альфа',
      });

      const byCf = await service.list(privileged, { from: FROM, to: TO, filterTree: cfTree });
      expect(byCf.items).toHaveLength(1);
      expect(byCf.items[0]!.id).toBe(secretRow.id);

      const byMeeting = await service.list(privileged, {
        from: FROM,
        to: TO,
        filterTree: meetingTree,
      });
      expect(byMeeting.items).toHaveLength(1);
      expect(byMeeting.items[0]!.id).toBe(secretRow.id);
    }
  });

  it('поддерживает все 9 системных полей, cf.<uuid>, ActorToken и viewId', async () => {
    const targetRow = makeBookingRow('00000000-0000-4000-8000-000000002001', {
      hideDetails: false,
      title: 'Выезд на объект Минск',
      status: 'pending',
      endsAt: null,
      eventId: null,
      customFields: { [CF_PURPOSE]: 'Геодезия' },
      resource: {
        id: RES_1,
        name: 'УАЗ',
        typeId: TYPE_ID,
        color: '#000000',
        ownerUserId: OWNER_ID,
        status: 'maintenance',
        type: {
          id: TYPE_ID,
          accessJson: restrictedTypeAccess,
          color: '#000000',
          formJson: { fields: [] },
          requiresApproval: true,
          allowOpenEnded: true,
          linkedResourceTypeId: null,
          linkedResourceOptional: true,
          archivedAt: null,
        },
      },
    });
    const otherRow = makeBookingRow('00000000-0000-4000-8000-000000002002', {
      hideDetails: false,
      resourceId: RES_2,
      holderUserId: STRANGER_ID,
      status: 'confirmed',
      resource: {
        id: RES_2,
        name: 'Другая машина',
        typeId: TYPE_2_ID,
        color: '#000000',
        ownerUserId: STRANGER_ID,
        status: 'available',
        type: {
          id: TYPE_2_ID,
          accessJson: restrictedTypeAccess,
          color: '#000000',
          formJson: { fields: [] },
          requiresApproval: false,
          allowOpenEnded: false,
          linkedResourceTypeId: null,
          linkedResourceOptional: true,
          archivedAt: null,
        },
      },
    });

    const viewTree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [
        { kind: 'rule', field: 'holderUserId', op: 'eq', value: { kind: 'me' } },
        {
          kind: 'rule',
          field: 'ownerUserId',
          op: 'eq',
          value: { kind: 'department', id: DEPT_ID, includeSubdepartments: true },
        },
      ],
    };

    const { service, savedViews, actorResolver } = createBookingTestService(
      [targetRow, otherRow],
      viewTree,
    );
    const holder = makeBookingTestUser(HOLDER_ID);

    const res = await service.list(holder, {
      from: FROM,
      to: TO,
      viewId: VIEW_ID,
      filterTree: {
        kind: 'group',
        logic: 'and',
        items: [
          { kind: 'rule', field: 'title', op: 'contains', value: 'Минск' },
          { kind: 'rule', field: 'typeId', op: 'eq', value: TYPE_ID },
          { kind: 'rule', field: 'resourceId', op: 'eq', value: RES_1 },
          { kind: 'rule', field: 'status', op: 'eq', value: 'pending' },
          { kind: 'rule', field: 'resourceStatus', op: 'eq', value: 'maintenance' },
          { kind: 'rule', field: 'openEnded', op: 'eq', value: true },
          { kind: 'rule', field: 'linkedToMeeting', op: 'eq', value: false },
          { kind: 'rule', field: `cf.${CF_PURPOSE}`, op: 'eq', value: 'Геодезия' },
        ],
      },
    });

    expect(savedViews.resolveFilterTree).toHaveBeenCalledWith(VIEW_ID, 'resource_booking', holder);
    expect(actorResolver.resolveTokens).toHaveBeenCalledTimes(1);
    expect(res.items).toHaveLength(1);
    expect(res.items[0]!.id).toBe(targetRow.id);

    // Чужой viewId возвращает 404.
    await expect(
      service.list(holder, { from: FROM, to: TO, viewId: '00000000-0000-4000-8000-000000000999' }),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });

  it('отклоняет невалидное поле кодом 422 даже при пустом окне бронирований', async () => {
    const { service } = createBookingTestService([]);
    const stranger = makeBookingTestUser(STRANGER_ID);
    await expect(
      service.list(stranger, {
        from: FROM,
        to: TO,
        filterTree: {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'comment', op: 'contains', value: 'тайна' }],
        },
      }),
    ).rejects.toMatchObject({ code: ErrorCode.LIST_FIELD_INVALID, httpStatus: 422 });
  });
});
