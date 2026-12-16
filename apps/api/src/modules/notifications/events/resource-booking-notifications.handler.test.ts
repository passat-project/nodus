import {
  NOTIFICATION_EVENTS,
  Permission,
  RESOURCE_EVENTS,
  type DomainEvent,
  type ResourceBookingEventPayload,
} from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { ResourceBookingNotificationsHandler } from './resource-booking-notifications.handler.js';

/** Фиксированные UUID участников и сущностей для тестов обработчика. */
const ACTOR = '00000000-0000-4000-8000-000000000001';
const HOLDER = '00000000-0000-4000-8000-000000000002';
const OWNER_MAIN = '00000000-0000-4000-8000-000000000003';
const OWNER_LINKED = '00000000-0000-4000-8000-000000000004';
const MANAGER_A = '00000000-0000-4000-8000-000000000005';
const ADMIN_FALLBACK = '00000000-0000-4000-8000-000000000006';
const BOOKING_ID = '00000000-0000-4000-8000-000000000101';
const RESOURCE_ID = '00000000-0000-4000-8000-000000000201';
const TYPE_ID = '00000000-0000-4000-8000-000000000301';

/** Собирает валидный payload события бронирования ресурса. */
function makePayload(
  overrides: Partial<ResourceBookingEventPayload> = {},
): ResourceBookingEventPayload {
  return {
    bookingId: BOOKING_ID,
    seriesId: null,
    resourceId: RESOURCE_ID,
    resourceName: 'Конференц-зал №11',
    typeId: TYPE_ID,
    holderUserId: HOLDER,
    createdById: HOLDER,
    resourceOwnerId: OWNER_MAIN,
    linkedResourceOwnerId: null,
    title: 'Совещание с заказчиком',
    startsAt: '2026-12-20T09:00:00.000Z',
    endsAt: '2026-12-20T10:00:00.000Z',
    status: 'confirmed',
    hideDetails: false,
    ...overrides,
  };
}

/** Собирает доменное событие для обработчика. */
function makeEvent(
  type: string,
  payload: Record<string, unknown>,
  actorId: string | null = ACTOR,
): DomainEvent<Record<string, unknown>> {
  return {
    id: '00000000-0000-4000-8000-000000000999',
    type,
    actorId,
    payload,
    createdAt: '2026-12-20T08:00:00.000Z',
  };
}

/** Создаёт экземпляр обработчика с моками зависимостей. */
function setup(options: { enabled?: boolean; adminIds?: string[]; skipCreate?: boolean } = {}) {
  const createFromEvent = vi.fn(async (rows: Array<Record<string, unknown>>) =>
    options.skipCreate ? [] : rows.map((row, index) => ({ ...row, seq: BigInt(10 + index) })),
  );
  const recordDeliveriesBatch = vi.fn(async () => undefined);
  const eventBus = { emit: vi.fn(async () => undefined) };
  const featureFlags = { isEnabled: vi.fn(async () => options.enabled ?? true) };
  const notifications = {
    shouldDeliver: vi.fn(async () => true),
    shouldDeliverBatch: vi.fn(async (items: ReadonlyArray<unknown>) => items.map(() => true)),
  };
  const membership = {
    holdersOf: vi.fn(async () =>
      (options.adminIds ?? [ADMIN_FALLBACK]).map((id) => ({ id, displayName: `User ${id}` })),
    ),
  };
  const logger = { setContext: vi.fn(), warn: vi.fn() };
  const handler = new ResourceBookingNotificationsHandler(
    { createFromEvent, recordDeliveriesBatch } as never,
    { run: (fn: (tx: unknown) => Promise<unknown>) => fn({}) } as never,
    eventBus as never,
    featureFlags as never,
    notifications as never,
    membership as never,
    logger as never,
  );
  return { handler, createFromEvent, eventBus, membership, logger };
}

describe('ResourceBookingNotificationsHandler (#470)', () => {
  it('BOOKING_CREATED (confirmed): уведомляет ответственных и держателя при оформлении менеджером', async () => {
    const { handler, createFromEvent, eventBus } = setup();
    await handler.handle(
      makeEvent(
        RESOURCE_EVENTS.BOOKING_CREATED,
        makePayload({
          createdById: ACTOR,
          holderUserId: HOLDER,
          resourceOwnerId: OWNER_MAIN,
          linkedResourceOwnerId: OWNER_LINKED,
        }),
      ),
    );
    const rows = createFromEvent.mock.calls[0]![0];
    expect(rows.map((r) => ({ userId: r.user_id, kind: r.kind, priority: r.priority }))).toEqual([
      { userId: OWNER_MAIN, kind: 'resource.booking_assigned_owner', priority: 'medium' },
      { userId: OWNER_LINKED, kind: 'resource.booking_assigned_owner', priority: 'medium' },
      { userId: HOLDER, kind: 'resource.booking_assigned_owner', priority: 'medium' },
    ]);
    expect(rows[0]).toMatchObject({ source_type: 'resource_booking', source_id: BOOKING_ID });
    expect(String(rows[0]!.subject_title)).toContain('Конференц-зал №11');
    expect(String(rows[0]!.subject_title)).toContain('Совещание с заказчиком');
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      NOTIFICATION_EVENTS.DISPATCH_BATCH,
      expect.anything(),
      expect.anything(),
    );
  });

  it('BOOKING_CREATED (pending): шлёт high-запрос согласования ответственным и исключает actorId', async () => {
    const { handler, createFromEvent } = setup();
    await handler.handle(
      makeEvent(
        RESOURCE_EVENTS.BOOKING_CREATED,
        makePayload({
          status: 'pending',
          resourceOwnerId: ACTOR,
          linkedResourceOwnerId: OWNER_LINKED,
          createdById: MANAGER_A,
          holderUserId: HOLDER,
        }),
        ACTOR,
      ),
    );
    const rows = createFromEvent.mock.calls[0]![0];
    expect(rows.map((r) => ({ userId: r.user_id, kind: r.kind, priority: r.priority }))).toEqual([
      { userId: OWNER_LINKED, kind: 'resource.booking_approval_requested', priority: 'high' },
      { userId: HOLDER, kind: 'resource.booking_assigned_owner', priority: 'medium' },
    ]);
  });

  it('BOOKING_CREATED (pending): fallback на approvalManagerUserIds и далее на calendar.manage_all', async () => {
    const first = setup();
    await first.handler.handle(
      makeEvent(
        RESOURCE_EVENTS.BOOKING_CREATED,
        makePayload({
          status: 'pending',
          resourceOwnerId: null,
          linkedResourceOwnerId: null,
          approvalManagerUserIds: [MANAGER_A, ACTOR],
        }),
        ACTOR,
      ),
    );
    expect(first.membership.holdersOf).not.toHaveBeenCalled();
    expect(first.createFromEvent.mock.calls[0]![0].map((r) => r.user_id)).toEqual([MANAGER_A]);

    const second = setup({ adminIds: [ADMIN_FALLBACK, ACTOR] });
    await second.handler.handle(
      makeEvent(
        RESOURCE_EVENTS.BOOKING_CREATED,
        makePayload({
          status: 'pending',
          resourceOwnerId: null,
          linkedResourceOwnerId: null,
          approvalManagerUserIds: [],
        }),
        ACTOR,
      ),
    );
    expect(second.membership.holdersOf).toHaveBeenCalledWith(Permission.CALENDAR_MANAGE_ALL);
    expect(second.createFromEvent.mock.calls[0]![0].map((r) => r.user_id)).toEqual([
      ADMIN_FALLBACK,
    ]);
  });

  it('BOOKING_CREATED: дедуплицирует одинаковых владельцев и формирует одно уведомление на серию', async () => {
    const { handler, createFromEvent, eventBus } = setup();
    await handler.handle(
      makeEvent(
        RESOURCE_EVENTS.BOOKING_CREATED,
        makePayload({
          resourceOwnerId: OWNER_MAIN,
          linkedResourceOwnerId: OWNER_MAIN,
          occurrencesCount: 5,
        }),
      ),
    );
    const rows = createFromEvent.mock.calls[0]![0];
    expect(rows).toHaveLength(1);
    expect(rows[0]!.user_id).toBe(OWNER_MAIN);
    expect(String(rows[0]!.preview)).toContain('5 повторений');
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      NOTIFICATION_EVENTS.DISPATCH_REQUESTED,
      expect.objectContaining({
        snapshot: expect.objectContaining({ sourceType: 'resource_booking', sourceId: BOOKING_ID }),
      }),
      expect.anything(),
    );
  });

  it('BOOKING_UPDATED: уведомляет ответственных ресурса и скрывает название при hideDetails: true', async () => {
    const { handler, createFromEvent } = setup();
    await handler.handle(
      makeEvent(
        RESOURCE_EVENTS.BOOKING_UPDATED,
        makePayload({
          resourceOwnerId: OWNER_MAIN,
          linkedResourceOwnerId: OWNER_LINKED,
          hideDetails: true,
          title: 'Секретная встреча',
        }),
      ),
    );
    const rows = createFromEvent.mock.calls[0]![0];
    expect(rows.map((r) => ({ userId: r.user_id, kind: r.kind }))).toEqual([
      { userId: OWNER_MAIN, kind: 'resource.booking_assigned_owner' },
      { userId: OWNER_LINKED, kind: 'resource.booking_assigned_owner' },
    ]);
    expect(String(rows[0]!.subject_title)).toContain('Конференц-зал №11');
    expect(String(rows[0]!.subject_title)).not.toContain('Секретная встреча');
    expect(String(rows[0]!.preview)).not.toContain('Секретная встреча');
  });

  it('BOOKING_STATUS_CHANGED: уведомляет держателя о решении (confirmed и rejected с причиной)', async () => {
    const approved = setup();
    await approved.handler.handle(
      makeEvent(
        RESOURCE_EVENTS.BOOKING_STATUS_CHANGED,
        makePayload({ status: 'confirmed', fromStatus: 'pending', toStatus: 'confirmed' }),
      ),
    );
    const approvedRows = approved.createFromEvent.mock.calls[0]![0];
    expect(approvedRows).toHaveLength(1);
    expect(approvedRows[0]).toMatchObject({
      user_id: HOLDER,
      kind: 'resource.booking_decision',
      priority: 'medium',
    });
    expect(String(approvedRows[0]!.preview)).toContain('Подтверждено');

    const rejected = setup();
    await rejected.handler.handle(
      makeEvent(
        RESOURCE_EVENTS.BOOKING_STATUS_CHANGED,
        makePayload({
          status: 'rejected',
          fromStatus: 'pending',
          toStatus: 'rejected',
          reason: 'Авто на плановом ТО',
          hideDetails: true,
          title: 'Закрытый выезд',
        }),
      ),
    );
    const rejectedRows = rejected.createFromEvent.mock.calls[0]![0];
    expect(rejectedRows).toHaveLength(1);
    expect(String(rejectedRows[0]!.preview)).toContain('Отклонено');
    expect(String(rejectedRows[0]!.preview)).toContain('Авто на плановом ТО');
    expect(String(rejectedRows[0]!.preview)).not.toContain('Закрытый выезд');
  });

  it('BOOKING_CANCELLED: при отмене другим шлёт high держателю и medium ответственным без дублей', async () => {
    const { handler, createFromEvent } = setup();
    await handler.handle(
      makeEvent(
        RESOURCE_EVENTS.BOOKING_CANCELLED,
        makePayload({
          status: 'cancelled',
          cancelledById: ACTOR,
          holderUserId: HOLDER,
          resourceOwnerId: HOLDER,
          linkedResourceOwnerId: OWNER_LINKED,
          hideDetails: true,
          title: 'Личная поездка',
        }),
        ACTOR,
      ),
    );
    const rows = createFromEvent.mock.calls[0]![0];
    // HOLDER является и держателем, и ответственным: побеждает более приоритетный booking_cancelled_by_other.
    expect(rows.map((r) => ({ userId: r.user_id, kind: r.kind, priority: r.priority }))).toEqual([
      { userId: HOLDER, kind: 'resource.booking_cancelled_by_other', priority: 'high' },
      { userId: OWNER_LINKED, kind: 'resource.booking_assigned_owner', priority: 'medium' },
    ]);
    expect(String(rows[0]!.preview)).not.toContain('Личная поездка');
  });

  it('не создаёт уведомлений при выключенном флаге, битом payload и повторной доставке', async () => {
    const disabled = setup({ enabled: false });
    await disabled.handler.handle(makeEvent(RESOURCE_EVENTS.BOOKING_CREATED, makePayload()));
    expect(disabled.createFromEvent).not.toHaveBeenCalled();

    const invalid = setup();
    await invalid.handler.handle(makeEvent(RESOURCE_EVENTS.BOOKING_CREATED, { bookingId: 'bad' }));
    expect(invalid.createFromEvent).not.toHaveBeenCalled();
    expect(invalid.logger.warn).toHaveBeenCalled();

    const duplicate = setup({ skipCreate: true });
    await duplicate.handler.handle(
      makeEvent(RESOURCE_EVENTS.BOOKING_CREATED, makePayload({ resourceOwnerId: OWNER_MAIN })),
    );
    expect(duplicate.eventBus.emit).not.toHaveBeenCalled();
  });
});
