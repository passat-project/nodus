import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@nodus/contracts';

import { applyExceptionsToBookingOccurrences } from './meeting-resources-linked.helper.js';
import { applyMasterOrSingleUpdateTx } from './meeting-update-series.helper.js';
import { persistSkippedResourcesTx, splitSkippedResources } from './meeting-update.helpers.js';

const U_ORG = '00000000-0000-4000-8000-000000000001';
const EV_ID = '00000000-0000-4000-8000-000000000101';
const RES_A = '00000000-0000-4000-8000-000000000201';
const RES_B = '00000000-0000-4000-8000-000000000202';
const orgUser: AuthUser = { id: U_ORG, email: 'org@t', displayName: 'Орг', permissions: [] };

const resRef = (resourceId: string) => ({
  resourceId,
  withLinked: false,
  linkedResourceId: null,
  customFields: {},
});

/** Фабрика записи события встречи для проверки серии с пропущенными ресурсами. */
function mkEvent(extra: Record<string, unknown> = {}) {
  return {
    id: EV_ID,
    organizerId: U_ORG,
    title: 'Серия',
    description: null,
    startsAt: new Date('2027-04-07T06:00:00.000Z'),
    endsAt: new Date('2027-04-07T07:00:00.000Z'),
    allDay: false,
    timezone: 'Europe/Minsk',
    recurrenceJson: { frequency: 'weekly', interval: 1, count: 3 },
    recurrenceUntil: null,
    seriesRootId: null,
    conversationId: null,
    isCompanyEvent: false,
    visibility: 'default',
    reminderMinutes: [15],
    resourcesJson: [resRef(RES_A)],
    cancelledAt: null,
    attendees: [],
    exceptions: [],
    ...extra,
  };
}

describe('серия встреч с пропущенными ресурсами (conflictPolicy=skip)', () => {
  it('applyExceptionsToBookingOccurrences исключает ранее пропущенные ресурсы из повторного бронирования', () => {
    const occ1 = '2027-04-07T06:00:00.000Z';
    const occ2 = '2027-04-14T06:00:00.000Z';
    const out = applyExceptionsToBookingOccurrences(
      [
        { occurrenceStart: occ1, period: { startsAt: occ1, endsAt: '2027-04-07T07:00:00.000Z' } },
        { occurrenceStart: occ2, period: { startsAt: occ2, endsAt: '2027-04-14T07:00:00.000Z' } },
      ],
      [
        {
          occurrenceStart: new Date(occ2),
          isCancelled: false,
          overrideStartsAt: null,
          overrideEndsAt: null,
          overrideTitle: null,
          overrideVisibility: null,
          overrideResourcesJson: null,
          skippedResourceIds: [RES_A],
          detachedResourceIds: [],
        },
      ] as never,
      { title: 'Серия', visibility: 'default', resources: [resRef(RES_A), resRef(RES_B)] },
    );
    expect(out[0]?.resources).toBeUndefined();
    expect(out[1]?.resources).toEqual([expect.objectContaining({ resourceId: RES_B })]);
  });

  it('applyMasterOrSingleUpdateTx при правке только заголовка не передаёт ранее пропущенный ресурс в резерв', async () => {
    const seriesStart = '2027-04-07T06:00:00.000Z';
    const seriesEnd = '2027-04-07T07:00:00.000Z';
    const occ2 = '2027-04-14T06:00:00.000Z';
    const reserveForOccurrencesTx = vi.fn(async () => ({
      skippedByOccurrence: new Map<string, string[]>(),
    }));
    const releaseForEventTx = vi.fn(async () => undefined);
    const upsertException = vi.fn(async () => ({}));
    const event = mkEvent({
      exceptions: [
        {
          occurrenceStart: new Date(occ2),
          skippedResourceIds: [RES_A],
          detachedResourceIds: [],
          overrideResourcesJson: null,
          isCancelled: false,
        },
      ],
    });
    await applyMasterOrSingleUpdateTx(
      {
        repo: {
          updateEvent: vi.fn().mockResolvedValue(undefined),
          detachSeriesChildren: vi.fn(),
          replaceAttendees: vi.fn().mockResolvedValue(undefined),
          deleteExceptions: vi.fn().mockResolvedValue(undefined),
          clearExceptionRsvps: vi.fn().mockResolvedValue(undefined),
          upsertException,
        } as never,
        resourceSync: { releaseForEventTx, reserveForOccurrencesTx } as never,
        reminders: { syncForEventTx: vi.fn().mockResolvedValue(undefined) } as never,
      },
      {} as never,
      {
        user: orgUser,
        actor: { userId: U_ORG, roleIds: [], departmentId: null, canManageAll: false },
        event: event as never,
        currentStartsAt: seriesStart,
        patchStartsAtDefined: false,
        patchEndsAtDefined: false,
        nextBody: {
          title: 'Серия (новое название)',
          description: null,
          startsAt: seriesStart,
          endsAt: seriesEnd,
          allDay: false,
          recurrence: { frequency: 'weekly', interval: 1, count: 3 },
          isCompanyEvent: false,
          visibility: 'default',
          reminderMinutes: [15],
          attendeeIds: [],
          resources: [resRef(RES_A)],
        },
        nextAttendeeIds: [],
        timeOrRuleChanged: false,
        conflictPolicy: 'fail',
        lockedMap: new Map(),
        initialFocusOcc: seriesStart,
      },
    );
    expect(releaseForEventTx).toHaveBeenCalled();
    expect(reserveForOccurrencesTx).toHaveBeenCalledTimes(1);
    const firstCall = reserveForOccurrencesTx.mock.calls[0] as unknown[] | undefined;
    const reserveInput = firstCall?.[1] as {
      occurrences: Array<{ occurrenceStart: string; resources?: Array<{ resourceId: string }> }>;
    };
    const skipped = reserveInput.occurrences.find((o) => o.occurrenceStart === occ2);
    expect(skipped?.resources).toEqual([]);
    expect(upsertException).not.toHaveBeenCalled();
  });

  it('persistSkippedResourcesTx сохраняет ранее пропущенные ресурсы вхождения при новом пропуске', async () => {
    const occ = new Date('2027-04-14T06:00:00.000Z');
    const upsertException = vi.fn(async () => ({}));
    await persistSkippedResourcesTx(
      { upsertException } as never,
      {} as never,
      EV_ID,
      new Map([['2027-04-14T06:00:00.000Z', [RES_B]]]),
      [{ occurrenceStart: occ, skippedResourceIds: [RES_A] }],
    );
    expect(upsertException).toHaveBeenCalledWith(
      EV_ID,
      occ,
      expect.objectContaining({ skippedResourceIds: [RES_A, RES_B] }),
      { skippedResourceIds: [RES_A, RES_B] },
      expect.anything(),
    );
  });

  it('splitSkippedResources делит ресурсы на бронируемые и ранее пропущенные', () => {
    const result = splitSkippedResources([resRef(RES_A), resRef(RES_B)], new Set([RES_A]));
    expect(result.toReserve.map((r) => r.resourceId)).toEqual([RES_B]);
    expect(result.preservedSkippedIds).toEqual([RES_A]);
  });
});
