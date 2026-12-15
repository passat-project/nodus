import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_RESOURCE_TYPE_ACCESS,
  ErrorCode,
  type AuthUser,
  type FilterGroup,
} from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { CalendarAccessService } from '../calendar-access.service.js';
import { BookingPresenterService } from './booking-presenter.service.js';
import { ResourceBookingsService } from './resource-bookings.service.js';

/** Фиксированные UUID для security-проверок бронирований ресурсов (#1319). */
const STRANGER_ID = '00000000-0000-4000-8000-000000000001';
const HOLDER_ID = '00000000-0000-4000-8000-000000000002';
const OWNER_ID = '00000000-0000-4000-8000-000000000003';
const MANAGER_ID = '00000000-0000-4000-8000-000000000004';
const DEPT_ID = '00000000-0000-4000-8000-000000000010';
const TYPE_ID = '00000000-0000-4000-8000-000000000020';
const TYPE_2_ID = '00000000-0000-4000-8000-000000000021';
const RES_1 = '00000000-0000-4000-8000-000000000101';
const RES_2 = '00000000-0000-4000-8000-000000000102';
const EVENT_ID = '00000000-0000-4000-8000-000000000201';
const CF_PURPOSE = '00000000-0000-4000-8000-000000000301';
const VIEW_ID = '00000000-0000-4000-8000-000000000401';

const FROM = '2026-12-01T00:00:00.000Z';
const TO = '2026-12-20T00:00:00.000Z';

const makeUser = (id: string): AuthUser => ({
  id,
  email: `${id.slice(0, 6)}@nodus.by`,
  displayName: 'Сотрудник',
  permissions: [],
});

const restrictedTypeAccess = {
  ...DEFAULT_RESOURCE_TYPE_ACCESS,
  manageResources: {
    mode: 'restricted' as const,
    userIds: [MANAGER_ID],
    departmentIds: [],
    roleIds: [],
  },
};

function makeBookingRow(id: string, patch: Record<string, unknown> = {}) {
  const now = new Date('2026-12-10T08:00:00.000Z');
  return {
    id,
    resourceId: RES_1,
    seriesId: null,
    eventId: EVENT_ID,
    linkedParentBookingId: null,
    holderUserId: HOLDER_ID,
    createdById: HOLDER_ID,
    title: 'Секрет поездки на объект Альфа',
    comment: 'Только для участников',
    startsAt: now,
    endsAt: new Date('2026-12-10T12:00:00.000Z'),
    slotIndex: 0,
    status: 'confirmed',
    hideDetails: true,
    customFields: { [CF_PURPOSE]: 'VIP-клиент' },
    decidedById: null,
    decidedAt: null,
    decisionReason: null,
    returnedAt: null,
    returnedById: null,
    createdAt: now,
    updatedAt: now,
    series: null,
    linkedParentBooking: null,
    linkedChildBookings: [],
    resource: {
      id: RES_1,
      name: 'Служебный седан',
      typeId: TYPE_ID,
      color: '#112233',
      ownerUserId: OWNER_ID,
      status: 'available',
      type: {
        id: TYPE_ID,
        accessJson: restrictedTypeAccess,
        color: '#112233',
        formJson: { fields: [] },
        requiresApproval: false,
        allowOpenEnded: true,
        linkedResourceTypeId: null,
        linkedResourceOptional: true,
        archivedAt: null,
      },
    },
    ...patch,
  };
}

function createService(rows: ReturnType<typeof makeBookingRow>[], viewTree?: FilterGroup) {
  const roles = { effectiveRoleIds: vi.fn(async () => []) };
  const org = { departmentAncestorIds: vi.fn(async () => []) };
  const users = {
    findRefs: vi.fn(async (ids: string[]) =>
      ids.map((id) => ({ id, displayName: 'Сотрудник', avatarUrl: null })),
    ),
    listActiveIds: vi.fn(async () => []),
    findIdsByDepartments: vi.fn(async () => []),
    filterActiveUserIds: vi.fn(async (ids: string[]) => ids),
  };
  const access = new CalendarAccessService(roles as never, org as never, users as never);

  const bookingsRepo = {
    findInWindow: vi.fn(async () => rows),
    findById: vi.fn(async () => rows[0] ?? null),
    findOverlappingActive: vi.fn(async () => []),
    findBusyInRange: vi.fn(async () => []),
  };
  const resourcesRepo = { findAll: vi.fn(async () => []) };
  const cfRegistry = { refsMany: vi.fn(async () => []) };
  const presenter = new BookingPresenterService(
    access,
    bookingsRepo as never,
    resourcesRepo as never,
    users as never,
    cfRegistry as never,
  );

  const savedViews = {
    resolveFilterTree: vi.fn(async (id: string) => {
      if (id !== VIEW_ID || !viewTree) throw DomainException.notFound('Saved view not found');
      return viewTree;
    }),
  };
  const actorResolver = {
    resolveTokens: vi.fn(async (actor: AuthUser) => ({
      userIdsByToken: new Map([
        ['me', [actor.id]],
        [`user:${HOLDER_ID}`, [HOLDER_ID]],
        [`dept:${DEPT_ID}:1`, [OWNER_ID]],
      ]),
      deptIdsByToken: new Map([[`dept:${DEPT_ID}:1`, [DEPT_ID]]]),
    })),
  };

  const service = new ResourceBookingsService(
    bookingsRepo as never,
    resourcesRepo as never,
    {} as never,
    access,
    presenter,
    {} as never,
    {} as never,
    cfRegistry as never,
    undefined,
    savedViews as never,
    actorResolver as never,
  );
  return { service, savedViews, actorResolver };
}

describe('ResourceBookingsService filterTree/viewId (Контур Б, zero-oracle I-F4, #1319)', () => {
  it('zero-oracle при detailsHidden: true — title/cf.*/linkedToMeeting возвращают 0 строк обычному сотруднику и видны владельцу/управляющему', async () => {
    const secretRow = makeBookingRow('00000000-0000-4000-8000-000000001001');
    const { service } = createService([secretRow]);

    const stranger = makeUser(STRANGER_ID);
    const owner = makeUser(OWNER_ID);
    const manager = makeUser(MANAGER_ID);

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

    const { service, savedViews, actorResolver } = createService([targetRow, otherRow], viewTree);
    const holder = makeUser(HOLDER_ID);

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
});
