import { vi } from 'vitest';
import type { AuthUser, FilterGroup, FilterRule } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { MeetingsQueryService } from './meetings-query.service.js';

/** Фиксированные UUID для детерминированных security-проверок (#1319). */
export const ME_ID = '00000000-0000-4000-8000-000000000001';
export const COLLEAGUE_ID = '00000000-0000-4000-8000-000000000002';
export const GUEST_ID = '00000000-0000-4000-8000-000000000003';
export const DEPT_ID = '00000000-0000-4000-8000-000000000010';
export const RES_1 = '00000000-0000-4000-8000-000000000101';
export const RES_2 = '00000000-0000-4000-8000-000000000102';
export const VIEW_ID = '00000000-0000-4000-8000-000000000201';
export const CF_ID = '00000000-0000-4000-8000-000000000301';

/** Границы тестового временного окна встреч. */
export const FROM = '2030-07-01T00:00:00.000Z';
export const TO = '2030-07-20T00:00:00.000Z';

/** Создаёт тестового пользователя с указанным ID. */
export const makeMeetingTestUser = (id: string): AuthUser => ({
  id,
  email: `${id.slice(0, 6)}@nodus.by`,
  displayName: 'Сотрудник',
  permissions: [],
});

/** Хелпер сборки AND-группы правил фильтрации. */
export const treeAnd = (items: FilterGroup['items']): FilterGroup => ({
  kind: 'group',
  logic: 'and',
  items,
});

/** Хелпер сборки одного правила фильтрации. */
export const rule = (
  field: string,
  op: 'contains' | 'eq' | 'in',
  value?: FilterRule['value'],
): FilterRule => ({
  kind: 'rule',
  field,
  op,
  value,
});

/** Создаёт моковую строку события календаря для тестов. */
export function makeEventRow(id: string, patch: Record<string, unknown> = {}) {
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

/** Собирает инстанс `MeetingsQueryService` с моками зависимостей. */
export function createMeetingTestService(
  events: ReturnType<typeof makeEventRow>[],
  viewTree?: FilterGroup,
) {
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
