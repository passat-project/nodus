import {
  ABSENCE_AUDIENCE_EVENTS,
  ABSENCE_BROADCAST_EVENTS,
  ABSENCE_EVENTS,
  EMPTY_UNREAD_BUCKETS,
  type AbsenceCounters,
} from '@nodus/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { absencesKeys } from '../absences/absences-keys.js';
import { useAuthStore } from '../auth-store.js';
import { pushAbsenceKeys } from './absences-invalidation.js';
import { DOMAIN_EVENTS } from './socket-domain-events.js';

const counters = (patch: Partial<AbsenceCounters> = {}): AbsenceCounters => ({
  buckets: { ...EMPTY_UNREAD_BUCKETS },
  inbox: { ...EMPTY_UNREAD_BUCKETS },
  mine: { ...EMPTY_UNREAD_BUCKETS },
  canApprove: false,
  ...patch,
});

function mockQueryClient(data?: AbsenceCounters) {
  return { getQueryData: vi.fn(() => data) } as never;
}

afterEach(() => {
  useAuthStore.setState({ user: null });
});

describe('pushAbsenceKeys (#1485)', () => {
  it('подписывает DOMAIN_EVENTS на broadcast и адресные события отсутствий', () => {
    for (const ev of [...ABSENCE_BROADCAST_EVENTS, ...ABSENCE_AUDIENCE_EVENTS]) {
      expect(DOMAIN_EVENTS).toContain(ev);
    }
  });

  it('анти-шторм: чужое отсутствие не дёргает counters и requests без права canApprove', () => {
    useAuthStore.setState({
      user: { id: 'me-1', email: 'me@nodus.local', displayName: 'Я', permissions: [] } as never,
    });
    const push = vi.fn();
    const batcher = { push, dispose: vi.fn(), flush: vi.fn() };

    expect(
      pushAbsenceKeys(
        batcher,
        ABSENCE_EVENTS.CREATED,
        { absenceId: 'a1', userId: 'other-user' },
        mockQueryClient(counters({ canApprove: false })),
      ),
    ).toBe(true);

    expect(push).toHaveBeenCalledWith(absencesKeys.windows(), 'list');
    expect(push).toHaveBeenCalledWith(absencesKeys.current(), 'list');
    expect(push).not.toHaveBeenCalledWith(absencesKeys.counters(), 'list');
    expect(push).not.toHaveBeenCalledWith(absencesKeys.requestsRoot(), 'list');
  });

  it('обновляет counters и requests у самого сотрудника и у согласующего (canApprove)', () => {
    useAuthStore.setState({
      user: { id: 'me-1', email: 'me@nodus.local', displayName: 'Я', permissions: [] } as never,
    });
    const push = vi.fn();
    const batcher = { push, dispose: vi.fn(), flush: vi.fn() };

    // Своя запись — обновляет счётчики и список.
    pushAbsenceKeys(
      batcher,
      ABSENCE_EVENTS.UPDATED,
      { absenceId: 'a1', userId: 'me-1' },
      mockQueryClient(counters({ canApprove: false })),
    );
    expect(push).toHaveBeenCalledWith(absencesKeys.counters(), 'list');
    expect(push).toHaveBeenCalledWith(absencesKeys.requestsRoot(), 'list');

    // Чужая запись при canApprove: true — тоже обновляет.
    push.mockClear();
    pushAbsenceKeys(
      batcher,
      ABSENCE_EVENTS.CREATED,
      { absenceId: 'a2', userId: 'other-user' },
      mockQueryClient(counters({ canApprove: true })),
    );
    expect(push).toHaveBeenCalledWith(absencesKeys.counters(), 'list');
    expect(push).toHaveBeenCalledWith(absencesKeys.requestsRoot(), 'list');
  });

  it('absence.counters_changed с reason=seen гасит только counters без пересортировки requests', () => {
    const push = vi.fn();
    const batcher = { push, dispose: vi.fn(), flush: vi.fn() };

    expect(pushAbsenceKeys(batcher, ABSENCE_EVENTS.COUNTERS_CHANGED, { reason: 'seen' })).toBe(
      true,
    );
    expect(push).toHaveBeenCalledWith(absencesKeys.counters(), 'list');
    expect(push).not.toHaveBeenCalledWith(absencesKeys.requestsRoot(), 'list');

    push.mockClear();
    expect(pushAbsenceKeys(batcher, ABSENCE_EVENTS.COUNTERS_CHANGED, { reason: 'reminder' })).toBe(
      true,
    );
    expect(push).toHaveBeenCalledWith(absencesKeys.counters(), 'list');
    expect(push).toHaveBeenCalledWith(absencesKeys.requestsRoot(), 'list');
  });

  it('absence.settings_updated обновляет settings и при canApprove обновляет counters', () => {
    const push = vi.fn();
    const batcher = { push, dispose: vi.fn(), flush: vi.fn() };

    pushAbsenceKeys(
      batcher,
      ABSENCE_EVENTS.SETTINGS_UPDATED,
      {},
      mockQueryClient(counters({ canApprove: false })),
    );
    expect(push).toHaveBeenCalledWith(absencesKeys.settings(), 'list');
    expect(push).not.toHaveBeenCalledWith(absencesKeys.counters(), 'list');

    push.mockClear();
    pushAbsenceKeys(
      batcher,
      ABSENCE_EVENTS.SETTINGS_UPDATED,
      {},
      mockQueryClient(counters({ canApprove: true })),
    );
    expect(push).toHaveBeenCalledWith(absencesKeys.settings(), 'list');
    expect(push).toHaveBeenCalledWith(absencesKeys.counters(), 'list');
    expect(push).toHaveBeenCalledWith(absencesKeys.requestsRoot(), 'list');
  });
});
