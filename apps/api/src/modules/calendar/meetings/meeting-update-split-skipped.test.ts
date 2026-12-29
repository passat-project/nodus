import { describe, expect, it, vi } from 'vitest';
import type { AuthUser, CreateMeetingBody } from '@nodus/contracts';

import { applyFollowingSplitTx } from './meeting-update-series.helper.js';
import { sameMeetingResources } from './meeting-update.helpers.js';
import { MeetingUpdateService } from './meeting-update.service.js';

const U_ORG = '00000000-0000-4000-8000-000000000001';
const EV_ID = '00000000-0000-4000-8000-000000000101';
const EX_ID = '00000000-0000-4000-8000-000000000301';
const RES_A = '00000000-0000-4000-8000-000000000201';
const RES_B = '00000000-0000-4000-8000-000000000202';
const OCC1 = '2027-04-07T06:00:00.000Z';
const OCC2 = '2027-04-14T06:00:00.000Z';
const OCC3 = '2027-04-21T06:00:00.000Z';
const OCC2_END = '2027-04-14T07:00:00.000Z';
const orgUser: AuthUser = { id: U_ORG, email: 'org@t', displayName: 'Орг', permissions: [] };
const actor = { userId: U_ORG, roleIds: [], departmentId: null, canManageAll: false };

const resRef = (resourceId: string) => ({
  resourceId,
  withLinked: false,
  linkedResourceId: null,
  customFields: {},
});

/** Фабрика строки исключения серии для проверки переноса пропущенных ресурсов. */
function mkException(occurrenceStart: string, extra: Record<string, unknown> = {}) {
  return {
    id: EX_ID,
    eventId: EV_ID,
    occurrenceStart: new Date(occurrenceStart),
    isCancelled: false,
    cancelledAt: null,
    cancellationReason: null,
    overrideStartsAt: null,
    overrideEndsAt: null,
    overrideAllDay: null,
    overrideTitle: null,
    overrideDescription: null,
    overrideDescriptionSet: false,
    overrideVisibility: null,
    overrideIsCompanyEvent: null,
    overrideReminderMinutes: null,
    overrideRemindersSet: false,
    overrideAttendeeIds: [],
    overrideAttendeesSet: false,
    overrideResourcesJson: null,
    overrideRsvpJson: {},
    skippedResourceIds: [],
    detachedResourceIds: [],
    createdAt: new Date(),
    updatedAt: new Date(),
    ...extra,
  };
}

/** Фабрика мастер-события серии (07/14/21.04.2027) для тестов пропусков ресурсов. */
function mkEvent(extra: Record<string, unknown> = {}) {
  return {
    id: EV_ID,
    organizerId: U_ORG,
    title: 'Серия',
    description: null,
    startsAt: new Date(OCC1),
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
    resourcesJson: [resRef(RES_A), resRef(RES_B)],
    cancelledAt: null,
    cancelledById: null,
    cancellationReason: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    attendees: [],
    exceptions: [],
    ...extra,
  };
}

/** Тело встречи после PATCH для мастера/хвоста серии. */
function meetingBody(extra: Partial<CreateMeetingBody> = {}): CreateMeetingBody {
  return {
    title: 'Серия (новое название)',
    description: null,
    startsAt: OCC1,
    endsAt: '2027-04-07T07:00:00.000Z',
    allDay: false,
    recurrence: { frequency: 'weekly', interval: 1, count: 3 },
    isCompanyEvent: false,
    visibility: 'default',
    reminderMinutes: [15],
    attendeeIds: [],
    resources: [resRef(RES_A), resRef(RES_B)],
    ...extra,
  };
}

describe('пропущенные ресурсы серии: split и scope=this', () => {
  it('sameMeetingResources сравнивает состав ресурсов без зависимости от порядка', () => {
    expect(
      sameMeetingResources([resRef(RES_A), resRef(RES_B)], [resRef(RES_B), resRef(RES_A)]),
    ).toBe(true);
    expect(sameMeetingResources([resRef(RES_A)], [resRef(RES_B)])).toBe(false);
  });

  it('applyFollowingSplitTx переносит пропуск ресурса из точки разбиения в хвост', async () => {
    const createEvent = vi.fn(async () => ({}));
    const deleteExceptionForOccurrence = vi.fn(async () => undefined);
    const moveExceptionsToEvent = vi.fn(async () => undefined);
    const deleteExceptions = vi.fn(async () => undefined);
    const upsertException = vi.fn(async () => ({}));
    const reserveForOccurrencesTx = vi.fn(async () => ({
      skippedByOccurrence: new Map<string, string[]>([[OCC2, [RES_B]]]),
    }));
    const event = mkEvent({
      exceptions: [mkException(OCC2, { skippedResourceIds: [RES_A] })],
    });
    const nextBody = meetingBody({ startsAt: OCC2, endsAt: OCC2_END });

    await applyFollowingSplitTx(
      {
        repo: {
          updateEvent: vi.fn(async () => undefined),
          createEvent,
          deleteExceptionForOccurrence,
          moveExceptionsToEvent,
          deleteExceptions,
          upsertException,
        } as never,
        resourceSync: {
          releaseForEventTx: vi.fn(async () => undefined),
          reserveForOccurrencesTx,
        } as never,
        reminders: { syncForEventTx: vi.fn(async () => undefined) } as never,
      },
      {} as never,
      {
        user: orgUser,
        actor,
        event: event as never,
        baseRule: { frequency: 'weekly', interval: 1, count: 3 },
        stamp: '2027-04-14T06:00:00Z',
        stampDate: new Date(OCC2),
        nextBody,
        nextAttendeeIds: [],
        patchRecurrenceDefined: false,
        timeOrRuleChanged: false,
        conflictPolicy: 'fail',
        lockedMap: new Map(),
      },
    );

    const createArgs = createEvent.mock.calls[0] as unknown[] | undefined;
    const tailEventId = (createArgs?.[0] as { id: string }).id;
    expect(deleteExceptionForOccurrence).toHaveBeenCalledWith(
      EV_ID,
      new Date(OCC2),
      expect.anything(),
    );
    expect(moveExceptionsToEvent).toHaveBeenCalledWith(
      EV_ID,
      tailEventId,
      new Date(OCC2),
      expect.anything(),
    );
    const reserveCall = reserveForOccurrencesTx.mock.calls[0] as unknown[] | undefined;
    const reserveInput = reserveCall?.[1] as {
      occurrences: Array<{ occurrenceStart: string; resources?: Array<{ resourceId: string }> }>;
    };
    const splitOcc = reserveInput.occurrences.find((o) => o.occurrenceStart === OCC2);
    expect(splitOcc?.resources?.map((r) => r.resourceId)).toEqual([RES_B]);
    const nextOcc = reserveInput.occurrences.find((o) => o.occurrenceStart === OCC3);
    expect(nextOcc?.resources).toBeUndefined();
    expect(upsertException).toHaveBeenCalledTimes(1);
    expect(upsertException).toHaveBeenCalledWith(
      tailEventId,
      new Date(OCC2),
      expect.objectContaining({ skippedResourceIds: [RES_A, RES_B] }),
      { skippedResourceIds: [RES_A, RES_B] },
      expect.anything(),
    );
  });

  it('scope=this с полным payload и тем же составом ресурсов сохраняет пропуск', async () => {
    const event = mkEvent({
      exceptions: [mkException(OCC2, { skippedResourceIds: [RES_A] })],
    });
    const upsertException = vi.fn(async () => ({}));
    const reserveForOccurrencesTx = vi.fn(async () => ({
      skippedByOccurrence: new Map<string, string[]>(),
    }));
    const repo = {
      findById: vi.fn(async () => event),
      lockEventForUpdate: vi.fn(async () => ({ id: EV_ID })),
      upsertException,
      deleteExceptionForOccurrence: vi.fn(async () => undefined),
      deleteExceptions: vi.fn(async () => undefined),
      moveExceptionsToEvent: vi.fn(async () => undefined),
      findSeriesConversationId: vi.fn(async () => null),
    };
    const service = new MeetingUpdateService(
      repo as never,
      { getById: vi.fn(async () => ({ id: EV_ID, title: 'Новое название' })) } as never,
      {
        collectLockResourceIds: vi.fn(async () => []),
        releaseForEventTx: vi.fn(async () => undefined),
        reserveForOccurrencesTx,
      } as never,
      { lockByIdsForUpdate: vi.fn(async () => []) } as never,
      {
        resolveActor: vi.fn(async () => ({
          userId: U_ORG,
          roleIds: [],
          departmentId: null,
          canManageAll: false,
        })),
      } as never,
      { runRetryable: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) } as never,
      { emit: vi.fn(async () => undefined) } as never,
      { filterActiveUserIds: vi.fn(async (ids: string[]) => ids) } as never,
      {
        syncForEventTx: vi.fn(async () => undefined),
        cancelForEventTx: vi.fn(async () => undefined),
      } as never,
    );

    await service.update(orgUser, EV_ID, {
      occurrenceStart: OCC2,
      scope: 'this',
      title: 'Новое название',
      description: null,
      startsAt: OCC2,
      endsAt: OCC2_END,
      allDay: false,
      isCompanyEvent: false,
      visibility: 'default',
      reminderMinutes: [15],
      attendeeIds: [],
      resources: [resRef(RES_B), resRef(RES_A)],
    });

    const reserveCall = reserveForOccurrencesTx.mock.calls[0] as unknown[] | undefined;
    const reserveInput = reserveCall?.[1] as {
      resources: Array<{ resourceId: string }>;
    };
    expect(reserveInput.resources.map((r) => r.resourceId)).toEqual([RES_B]);
    expect(upsertException).toHaveBeenCalledWith(
      EV_ID,
      new Date(OCC2),
      expect.objectContaining({ skippedResourceIds: [RES_A] }),
      expect.objectContaining({ skippedResourceIds: [RES_A] }),
      expect.anything(),
    );
  });
});
