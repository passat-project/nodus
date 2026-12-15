// @vitest-environment jsdom
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ErrorCode,
  Permission,
  shiftAbsenceDate,
  type Absence,
  type AbsenceCounters,
  type AbsenceList,
  type AbsenceRequestsResponse,
} from '@nodus/contracts';

import { demoAbsences, type MockAbsence } from '../../mocks/data/absences.js';
import { demoRoles, demoRoleIds } from '../../mocks/data/roles.js';
import { demoUserListItems, userIds } from '../../mocks/data/users.js';
import { rememberMockLogin, resetMockLogin } from '../../mocks/mock-actor.js';
import { resetMockAbsenceSettings } from './absences-mock-model.js';
import { absencesHandlers } from './absences-handlers.js';

const BASE = window.location.origin;
const server = setupServer(...absencesHandlers);
let initialSnapshot: MockAbsence[] = [];

function emailOf(id: string): string {
  const found = demoUserListItems.find((u) => u.id === id);
  if (!found) throw new Error(`Demo user ${id} not found`);
  return found.email;
}

beforeAll(() => {
  server.listen({ onUnhandledRequest: 'error' });
  initialSnapshot = structuredClone(demoAbsences);
});

beforeEach(() => {
  demoAbsences.splice(0, demoAbsences.length, ...structuredClone(initialSnapshot));
  resetMockAbsenceSettings();
  resetMockLogin();
});

afterEach(() => {
  server.resetHandlers();
  resetMockLogin();
});

afterAll(() => {
  server.close();
});

describe('MSW parity-инварианты absencesHandlers (#1485)', () => {
  it('демо-роли содержат системную роль hr, а у admin исключён absence.approve', () => {
    const admin = demoRoles.find((r) => r.id === demoRoleIds.admin);
    const hr = demoRoles.find((r) => r.id === demoRoleIds.hr);
    expect(admin?.permissions).not.toContain(Permission.ABSENCE_APPROVE);
    expect(hr?.isSystem).toBe(true);
    expect(hr?.permissions).toContain(Permission.ABSENCE_APPROVE);
    expect(hr?.permissions).toContain(Permission.ABSENCE_MANAGE);
  });

  it('1) POST { status: confirmed } без права возвращает 403 ABSENCE_APPROVAL_REQUIRED', async () => {
    rememberMockLogin(emailOf(userIds.akulich));
    const res = await fetch(`${BASE}/api/v1/absences`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        userId: userIds.akulich,
        type: 'vacation',
        status: 'confirmed',
        startDate: '2026-12-20',
        endDate: '2026-12-25',
      }),
    });
    expect(res.status).toBe(403);
    const err = (await res.json()) as { code: string };
    expect(err.code).toBe(ErrorCode.ABSENCE_APPROVAL_REQUIRED);
  });

  it('2) PATCH/DELETE на confirmed-записи сотрудника возвращает 403', async () => {
    rememberMockLogin(emailOf(userIds.akulich));
    const confirmed = demoAbsences.find(
      (a) => a.userId === userIds.akulich && a.status === 'confirmed',
    );
    expect(confirmed).toBeTruthy();

    const patchRes = await fetch(`${BASE}/api/v1/absences/${confirmed!.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ comment: 'Попытка правки' }),
    });
    expect(patchRes.status).toBe(403);

    const delRes = await fetch(`${BASE}/api/v1/absences/${confirmed!.id}`, {
      method: 'DELETE',
    });
    expect(delRes.status).toBe(403);
  });

  it('3) пустая причина в reject → 400, повторный approve/reject → 409', async () => {
    rememberMockLogin(emailOf(userIds.karpovich)); // Кадровик (hr)
    const planned = demoAbsences.find((a) => a.status === 'planned');
    expect(planned).toBeTruthy();

    const badReject = await fetch(`${BASE}/api/v1/absences/${planned!.id}/reject`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ comment: '   ' }),
    });
    expect(badReject.status).toBe(400);

    const okApprove = await fetch(`${BASE}/api/v1/absences/${planned!.id}/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(okApprove.status).toBe(200);
    const approved = (await okApprove.json()) as Absence;
    expect(approved.status).toBe('confirmed');

    const conflictApprove = await fetch(`${BASE}/api/v1/absences/${planned!.id}/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(conflictApprove.status).toBe(409);

    const conflictReject = await fetch(`${BASE}/api/v1/absences/${planned!.id}/reject`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ comment: 'Поздно' }),
    });
    expect(conflictReject.status).toBe(409);
  });

  it('4) inbox без canApprove → 403, а GET /absences скрывает rejected', async () => {
    rememberMockLogin(emailOf(userIds.akulich));
    const inboxRes = await fetch(`${BASE}/api/v1/absences/requests?tab=inbox`);
    expect(inboxRes.status).toBe(403);

    const today = new Date().toISOString().slice(0, 10);
    const from = shiftAbsenceDate(today, -30);
    const to = shiftAbsenceDate(today, 90);
    const listRes = await fetch(`${BASE}/api/v1/absences?from=${from}&to=${to}`);
    expect(listRes.status).toBe(200);
    const list = (await listRes.json()) as AbsenceList;
    expect(list.items.some((a) => a.status === 'rejected')).toBe(false);
  });

  it('5) seen обновляет employeeSeenTier и гасит счётчик mine', async () => {
    rememberMockLogin(emailOf(userIds.klimovich));
    const beforeCounters = (await (
      await fetch(`${BASE}/api/v1/absences/counters`)
    ).json()) as AbsenceCounters;
    expect(beforeCounters.mine.important).toBeGreaterThan(0);

    const mineBefore = (await (
      await fetch(`${BASE}/api/v1/absences/requests?tab=mine&status=all`)
    ).json()) as AbsenceRequestsResponse;
    const unreadIds = mineBefore.items.filter((i) => i.unread).map((i) => i.absence.id);
    expect(unreadIds.length).toBeGreaterThan(0);

    const seenRes = await fetch(`${BASE}/api/v1/absences/requests/seen`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ids: unreadIds }),
    });
    expect(seenRes.status).toBe(204);

    const afterCounters = (await (
      await fetch(`${BASE}/api/v1/absences/counters`)
    ).json()) as AbsenceCounters;
    expect(afterCounters.mine.important).toBe(0);
    expect(afterCounters.mine.normal).toBe(0);
    expect(afterCounters.mine.quiet).toBe(0);
  });

  it('6) демо-данные содержат ≥ 10 заявок, включая больничный поверх отпуска и отклонённые', async () => {
    rememberMockLogin(emailOf(userIds.karpovich));
    const inboxRes = await fetch(`${BASE}/api/v1/absences/requests?tab=inbox&status=all`);
    expect(inboxRes.status).toBe(200);
    const inbox = (await inboxRes.json()) as AbsenceRequestsResponse;
    const plannedCount = inbox.items.filter((i) => i.absence.status === 'planned').length;
    expect(plannedCount).toBeGreaterThanOrEqual(10);
    expect(inbox.items.some((i) => i.overlappingVacations.length > 0)).toBe(true);
    expect(inbox.items.some((i) => i.absence.status === 'rejected')).toBe(true);
  });
});
