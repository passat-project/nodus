import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, type AuthUser, type FilterGroup, type FilterRule } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { MeetingsQueryService } from './meetings-query.service.js';

/** Фиксированные UUID для детерминированных security-проверок (#1319). */
const ME_ID = '00000000-0000-4000-8000-000000000001';
const COLLEAGUE_ID = '00000000-0000-4000-8000-000000000002';
const GUEST_ID = '00000000-0000-4000-8000-000000000003';
const DEPT_ID = '00000000-0000-4000-8000-000000000010';
const RES_1 = '00000000-0000-4000-8000-000000000101';
const RES_2 = '00000000-0000-4000-8000-000000000102';
const VIEW_ID = '00000000-0000-4000-8000-000000000201';
const CF_ID = '00000000-0000-4000-8000-000000000301';

const FROM = '2030-07-01T00:00:00.000Z';
const TO = '2030-07-20T00:00:00.000Z';

const makeUser = (id: string): AuthUser => ({
  id,
  email: `${id.slice(0, 6)}@nodus.by`,
  displayName: 'Сотрудник',
  permissions: [],
});

const treeAnd = (items: FilterGroup['items']): FilterGroup => ({
  kind: 'group',
  logic: 'and',
  items,
});
const rule = (
  field: string,
  op: 'contains' | 'eq' | 'in',
  value?: FilterRule['value'],
): FilterRule => ({
  kind: 'rule',
  field,
  op,
  value,
});

function makeEventRow(id: string, patch: Record<string, unknown> = {}) {
  return {
    id,
    organizerId: ME_ID,
    title: 'Рабочая встреча',
    description: null,
    startsAt: new Date('2030-07-10T07:00:00.000Z'),
    endsAt: new Date('2030-07-10T08:00:00.000Z'),
    allDay: false,
    timezone: 'Europe/Minsk',
    recurrenceJson: null,
    recurrenceUntil: null,
    seriesRootId: null,
    isCompanyEvent: false,
    visibility: 'default',
    reminderMinutes: [15],
    resourcesJson: [],
    conversationId: null,
    cancelledAt: null,
    cancelledById: null,
    cancellationReason: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    attendees: [
      {
        eventId: id,
        userId: ME_ID,
        rsvpStatus: 'accepted',
        rsvpComment: null,
        respondedAt: new Date(),
      },
    ],
    exceptions: [],
    ...patch,
  };
}

function createService(events: ReturnType<typeof makeEventRow>[], viewTree?: FilterGroup) {
  const repo = {
    findInWindow: vi.fn(async () => events),
    findBookingsForWindow: vi.fn(async () => []),
    findById: vi.fn(async () => null),
  };
  const resourcesRepo = {
    findAll: vi.fn(async () => [
      { id: RES_1, name: 'Переговорная 1' },
      { id: RES_2, name: 'Переговорная 2' },
    ]),
  };
  const users = { findRefs: vi.fn(async () => []), findBirthdaysInRange: vi.fn(async () => []) };
  const deadlines = { listDeadlinesForActor: vi.fn(async () => []) };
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
        [`user:${COLLEAGUE_ID}`, [COLLEAGUE_ID]],
        [`dept:${DEPT_ID}:1`, [ME_ID, GUEST_ID]],
      ]),
      deptIdsByToken: new Map([[`dept:${DEPT_ID}:1`, [DEPT_ID]]]),
    })),
  };

  const svc = new MeetingsQueryService(
    repo as never,
    resourcesRepo as never,
    users as never,
    deadlines as never,
    savedViews as never,
    actorResolver as never,
  );
  return { svc, savedViews, actorResolver };
}

describe('MeetingsQueryService filterTree/viewId (Контур Б, zero-oracle I-F4, #1319)', () => {
  it('zero-oracle на opaqueBusy: подбор секретного title/организатора/участника/ресурса/видимости возвращает 0 строк', async () => {
    const privateEvent = makeEventRow('00000000-0000-4000-8000-000000001001', {
      organizerId: COLLEAGUE_ID,
      title: 'Секрет слияния',
      visibility: 'private',
      recurrenceJson: { frequency: 'daily', interval: 1, count: 2 },
      resourcesJson: [
        { resourceId: RES_1, withLinked: false, linkedResourceId: null, customFields: {} },
      ],
      attendees: [
        {
          eventId: '00000000-0000-4000-8000-000000001001',
          userId: COLLEAGUE_ID,
          rsvpStatus: 'accepted',
          rsvpComment: null,
          respondedAt: new Date(),
        },
      ],
    });
    const { svc } = createService([privateEvent]);
    const me = makeUser(ME_ID);
    const colleague = makeUser(COLLEAGUE_ID);

    // Без фильтра на сетке коллеги видны оба вхождения как opaqueBusy.
    const baseline = await svc.list(me, {
      from: FROM,
      to: TO,
      view: 'week',
      colleagueId: COLLEAGUE_ID,
    });
    expect(baseline.items).toHaveLength(2);
    expect(baseline.items[0]).toMatchObject({ opaqueBusy: true });

    // Любые позитивные условия по приватным/скрытым полям не раскрывают opaqueBusy (zero-oracle).
    const oracleProbes: FilterGroup[] = [
      treeAnd([rule('title', 'contains', 'Секрет')]),
      treeAnd([rule('organizer', 'eq', { kind: 'user', id: COLLEAGUE_ID })]),
      treeAnd([rule('attendee', 'eq', { kind: 'user', id: COLLEAGUE_ID })]),
      treeAnd([rule('resource', 'eq', RES_1)]),
      treeAnd([rule('visibility', 'eq', 'private')]),
      treeAnd([rule('repeating', 'eq', true)]),
      treeAnd([rule('rsvpStatus', 'eq', 'accepted')]),
    ];

    for (const filterTree of oracleProbes) {
      const res = await svc.list(me, {
        from: FROM,
        to: TO,
        view: 'week',
        colleagueId: COLLEAGUE_ID,
        filterTree,
      });
      expect(res.items).toEqual([]);
    }

    // Сам участник/организатор видит встречу и находит её по тем же фильтрам.
    const own = await svc.list(colleague, {
      from: FROM,
      to: TO,
      view: 'week',
      filterTree: oracleProbes[0],
    });
    expect(own.items).toHaveLength(2);
    expect(own.items[0]).toMatchObject({ opaqueBusy: false, title: 'Секрет слияния' });
  });

  it('поддерживает все 7 полей, ActorToken (me/department) и viewId через SAVED_VIEW_READER', async () => {
    const evMatch = makeEventRow('00000000-0000-4000-8000-000000001011', {
      organizerId: ME_ID,
      title: 'Планёрка объекта',
      visibility: 'private',
      recurrenceJson: { frequency: 'weekly', interval: 1, count: 1 },
      resourcesJson: [
        { resourceId: RES_1, withLinked: false, linkedResourceId: null, customFields: {} },
      ],
      attendees: [
        {
          eventId: '00000000-0000-4000-8000-000000001011',
          userId: ME_ID,
          rsvpStatus: 'accepted',
          rsvpComment: null,
          respondedAt: new Date(),
        },
        {
          eventId: '00000000-0000-4000-8000-000000001011',
          userId: GUEST_ID,
          rsvpStatus: 'tentative',
          rsvpComment: null,
          respondedAt: null,
        },
      ],
    });
    const evOther = makeEventRow('00000000-0000-4000-8000-000000001012', {
      organizerId: COLLEAGUE_ID,
      title: 'Другая встреча',
      visibility: 'default',
      resourcesJson: [
        { resourceId: RES_2, withLinked: false, linkedResourceId: null, customFields: {} },
      ],
      attendees: [
        {
          eventId: '00000000-0000-4000-8000-000000001012',
          userId: COLLEAGUE_ID,
          rsvpStatus: 'accepted',
          rsvpComment: null,
          respondedAt: new Date(),
        },
        {
          eventId: '00000000-0000-4000-8000-000000001012',
          userId: ME_ID,
          rsvpStatus: 'pending',
          rsvpComment: null,
          respondedAt: null,
        },
      ],
    });

    const viewTree = treeAnd([
      rule('organizer', 'eq', { kind: 'me' }),
      rule('attendee', 'in', [{ kind: 'department', id: DEPT_ID, includeSubdepartments: true }]),
    ]);
    const { svc, savedViews, actorResolver } = createService([evMatch, evOther], viewTree);
    const me = makeUser(ME_ID);

    const res = await svc.list(me, {
      from: FROM,
      to: TO,
      view: 'week',
      viewId: VIEW_ID,
      filterTree: treeAnd([
        rule('title', 'contains', 'объекта'),
        rule('rsvpStatus', 'eq', 'accepted'),
        rule('resource', 'eq', RES_1),
        rule('visibility', 'eq', 'private'),
        rule('repeating', 'eq', true),
      ]),
    });

    expect(savedViews.resolveFilterTree).toHaveBeenCalledWith(VIEW_ID, 'meeting', me);
    expect(actorResolver.resolveTokens).toHaveBeenCalledTimes(1);
    expect(res.items).toHaveLength(1);
    expect(res.items[0]).toMatchObject({ id: evMatch.id });

    // Невалидный viewId пробрасывает 404.
    await expect(
      svc.list(me, {
        from: FROM,
        to: TO,
        view: 'week',
        viewId: '00000000-0000-4000-8000-000000000999',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });

    // Попытка фильтровать по cf.* для встреч даёт 422 LIST_FIELD_INVALID.
    await expect(
      svc.list(me, {
        from: FROM,
        to: TO,
        view: 'week',
        filterTree: {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: `cf.${CF_ID}`, op: 'eq', value: 'x' }],
        },
      }),
    ).rejects.toMatchObject({ code: ErrorCode.LIST_FIELD_INVALID });
  });

  it('применяет filterTree строго ДО cursor и limit (пагинация без обрезанных страниц)', async () => {
    const events = [
      makeEventRow('00000000-0000-4000-8000-000000002001', {
        title: 'Мимо 1',
        startsAt: new Date('2030-07-02T07:00:00.000Z'),
        endsAt: new Date('2030-07-02T08:00:00.000Z'),
      }),
      makeEventRow('00000000-0000-4000-8000-000000002002', {
        title: 'Цель 1',
        startsAt: new Date('2030-07-03T07:00:00.000Z'),
        endsAt: new Date('2030-07-03T08:00:00.000Z'),
      }),
      makeEventRow('00000000-0000-4000-8000-000000002003', {
        title: 'Мимо 2',
        startsAt: new Date('2030-07-04T07:00:00.000Z'),
        endsAt: new Date('2030-07-04T08:00:00.000Z'),
      }),
      makeEventRow('00000000-0000-4000-8000-000000002004', {
        title: 'Цель 2',
        startsAt: new Date('2030-07-05T07:00:00.000Z'),
        endsAt: new Date('2030-07-05T08:00:00.000Z'),
      }),
      makeEventRow('00000000-0000-4000-8000-000000002005', {
        title: 'Цель 3',
        startsAt: new Date('2030-07-06T07:00:00.000Z'),
        endsAt: new Date('2030-07-06T08:00:00.000Z'),
      }),
    ];
    const { svc } = createService(events);
    const me = makeUser(ME_ID);
    const filterTree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: 'title', op: 'contains', value: 'Цель' }],
    };

    const page1 = await svc.list(me, { from: FROM, to: TO, view: 'list', limit: 2, filterTree });
    expect(page1.items.map((i) => (i as { id: string }).id)).toEqual([
      '00000000-0000-4000-8000-000000002002',
      '00000000-0000-4000-8000-000000002004',
    ]);
    expect(page1.nextCursor).toBeTruthy();

    const page2 = await svc.list(me, {
      from: FROM,
      to: TO,
      view: 'list',
      limit: 2,
      cursor: page1.nextCursor!,
      filterTree,
    });
    expect(page2.items.map((i) => (i as { id: string }).id)).toEqual([
      '00000000-0000-4000-8000-000000002005',
    ]);
    expect(page2.nextCursor).toBeNull();
  });
});
