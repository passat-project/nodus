import { vi } from 'vitest';
import { DEFAULT_RESOURCE_TYPE_ACCESS, type AuthUser, type FilterGroup } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { CalendarAccessService } from '../calendar-access.service.js';
import { BookingPresenterService } from './booking-presenter.service.js';
import { ResourceBookingsService } from './resource-bookings.service.js';

/** Фиксированные UUID для security-проверок бронирований ресурсов (#1319). */
export const STRANGER_ID = '00000000-0000-4000-8000-000000000001';
export const HOLDER_ID = '00000000-0000-4000-8000-000000000002';
export const OWNER_ID = '00000000-0000-4000-8000-000000000003';
export const MANAGER_ID = '00000000-0000-4000-8000-000000000004';
export const DEPT_ID = '00000000-0000-4000-8000-000000000010';
export const TYPE_ID = '00000000-0000-4000-8000-000000000020';
export const TYPE_2_ID = '00000000-0000-4000-8000-000000000021';
export const RES_1 = '00000000-0000-4000-8000-000000000101';
export const RES_2 = '00000000-0000-4000-8000-000000000102';
export const EVENT_ID = '00000000-0000-4000-8000-000000000201';
export const CF_PURPOSE = '00000000-0000-4000-8000-000000000301';
export const VIEW_ID = '00000000-0000-4000-8000-000000000401';

/** Границы тестового временного окна бронирований. */
export const FROM = '2026-12-01T00:00:00.000Z';
export const TO = '2026-12-20T00:00:00.000Z';

/** Создаёт тестового пользователя с указанным ID. */
export const makeBookingTestUser = (id: string): AuthUser => ({
  id,
  email: `${id.slice(0, 6)}@nodus.by`,
  displayName: 'Сотрудник',
  permissions: [],
});

/** Политика доступа типа ресурса с ограниченным списком управляющих. */
export const restrictedTypeAccess = {
  ...DEFAULT_RESOURCE_TYPE_ACCESS,
  manageResources: {
    mode: 'restricted' as const,
    userIds: [MANAGER_ID],
    departmentIds: [],
    roleIds: [],
  },
};

/** Создаёт моковую строку бронирования из БД с ресурсом и типом. */
export function makeBookingRow(id: string, patch: Record<string, unknown> = {}) {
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

/** Собирает инстанс `ResourceBookingsService` с моками репозиториев и провайдеров. */
export function createBookingTestService(
  rows: ReturnType<typeof makeBookingRow>[],
  viewTree?: FilterGroup,
) {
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
    { filterActiveUserIds: vi.fn(async (ids: string[]) => ids) } as never,
    undefined,
    savedViews as never,
    actorResolver as never,
  );
  return { service, savedViews, actorResolver };
}
