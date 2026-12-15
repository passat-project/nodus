import { http, HttpResponse } from 'msw';
import {
  ABSENCE_TYPES,
  ErrorCode,
  absenceRequestsQuerySchema,
  approveAbsenceBodySchema,
  canAddAbsence,
  canApproveAbsence,
  canCreateConfirmedAbsence,
  canEditAbsence,
  canManageAbsencesOf,
  checkAbsencePeriod,
  checkAbsenceTime,
  createAbsenceBodySchema,
  listAbsencesQuerySchema,
  markAbsenceRequestsSeenBodySchema,
  mergeAbsenceSettings,
  planVacationAdjust,
  rejectAbsenceBodySchema,
  updateAbsenceBodySchema,
  updateAbsenceSettingsBodySchema,
  type AbsenceList,
  type AbsenceManageScope,
  type ApproveAbsenceResult,
  type CreateAbsenceResult,
} from '@nodus/contracts';

import { demoAbsences, nextAbsenceId, type MockAbsence } from '../../mocks/data/absences.js';
import {
  mockAbsenceScope,
  mockAbsenceSettings,
  mockAbsencesInWindow,
  mockCurrentAbsences,
  mockIsActiveUser,
  mockOpenEnded,
  setMockAbsenceSettings,
  toMockAbsenceDto,
} from './absences-mock-model.js';
import {
  mockAbsenceCounters,
  mockAbsenceRequests,
  mockMarkAbsenceRequestsSeen,
} from './absences-mock-requests.js';

/**
 * MSW-домен `absences` (#1097, #1485): график, статусы «кого сейчас нет»,
 * единое окно «Заявки», приоритетные счётчики и настройки по ТК РБ.
 * Контракт, права и коды ошибок — паритет с сервером.
 */
const fail = (status: number, code: string, details?: Record<string, unknown>) =>
  HttpResponse.json({ code, message: code, ...(details ? { details } : {}) }, { status });

const invalid = () => fail(400, ErrorCode.VALIDATION_FAILED);
const notFound = () => fail(404, ErrorCode.NOT_FOUND);
const forbidden = () => fail(403, ErrorCode.FORBIDDEN);
const employeeInvalid = (field: string, reason: string) =>
  fail(422, ErrorCode.ABSENCE_EMPLOYEE_INVALID, { field, reason });

/** Заместитель: действующий сотрудник и не сам отсутствующий. */
function substituteIssue(userId: string, substituteId: string | null | undefined) {
  if (!substituteId) return null;
  if (substituteId === userId) return employeeInvalid('substituteId', 'same_as_user');
  return mockIsActiveUser(substituteId) ? null : employeeInvalid('substituteId', 'inactive');
}

function openEndedConflict(userId: string, exceptId: string | null) {
  const open = mockOpenEnded(userId, exceptId);
  return open ? fail(409, ErrorCode.ABSENCE_OPEN_ENDED_CONFLICT, { absenceId: open.id }) : null;
}

/** Применяет сдвиг оформленных трудовых отпусков при больничном (ст. 171 ТК РБ). */
function applyMockVacationAdjust(
  record: MockAbsence,
  adjust: 'extend' | 'cut' | 'none' | undefined,
  now: string,
): MockAbsence[] {
  if (record.type !== 'sick' || !adjust || adjust === 'none') return [];
  const vacations = mockAbsencesInWindow(
    record.startDate,
    record.endDate ?? record.startDate,
    record.userId,
  ).filter((item) => item.type === 'vacation' && item.status === 'confirmed');
  const adjusted: MockAbsence[] = [];
  for (const shift of planVacationAdjust(adjust, record, vacations)) {
    const vacation = demoAbsences.find((item) => item.id === shift.id);
    if (!vacation) continue;
    vacation.endDate = shift.endDate;
    vacation.updatedAt = now;
    adjusted.push(vacation);
  }
  return adjusted;
}

export const absencesHandlers = [
  // Буквальные сегменты — раньше параметрического `:id` (MSW матчит по порядку).
  http.get('/api/v1/absences/history', () => HttpResponse.json([])),
  http.get('/api/v1/absences/current', () =>
    HttpResponse.json(mockCurrentAbsences(mockAbsenceScope())),
  ),

  http.get('/api/v1/absences/scope', () => {
    const scope = mockAbsenceScope();
    return HttpResponse.json({
      all: scope.all,
      subordinateIds: [...scope.subordinateIds],
      canApprove: Boolean(scope.canApprove),
    } satisfies AbsenceManageScope);
  }),

  http.get('/api/v1/absences/counters', () =>
    HttpResponse.json(mockAbsenceCounters(mockAbsenceScope())),
  ),

  http.get('/api/v1/absences/requests', ({ request }) => {
    const params = new URL(request.url).searchParams;
    const query = absenceRequestsQuerySchema.safeParse({
      tab: params.get('tab') ?? undefined,
      range: params.get('range') ?? undefined,
      status: params.get('status') ?? undefined,
      departmentId: params.get('departmentId') ?? undefined,
      type: params.get('type') ?? undefined,
      search: params.get('search') ?? undefined,
      cursor: params.get('cursor') ?? undefined,
      limit: params.get('limit') ?? undefined,
    });
    if (!query.success) return invalid();
    const scope = mockAbsenceScope();
    if (query.data.tab === 'inbox' && !scope.canApprove) return forbidden();
    return HttpResponse.json(mockAbsenceRequests(scope, query.data));
  }),

  http.post('/api/v1/absences/requests/seen', async ({ request }) => {
    const parsed = markAbsenceRequestsSeenBodySchema.safeParse(
      await request.json().catch(() => null),
    );
    if (!parsed.success) return invalid();
    mockMarkAbsenceRequestsSeen(mockAbsenceScope(), parsed.data);
    return new HttpResponse(null, { status: 204 });
  }),

  http.get('/api/v1/absences/settings', () => HttpResponse.json(mockAbsenceSettings)),

  http.patch('/api/v1/absences/settings', async ({ request }) => {
    const scope = mockAbsenceScope();
    if (!scope.all && !scope.canApprove) return forbidden();
    const parsed = updateAbsenceSettingsBodySchema.safeParse(
      await request.json().catch(() => null),
    );
    if (!parsed.success) return invalid();
    const now = new Date().toISOString();
    const merged = mergeAbsenceSettings(
      {
        notifyEmployee: parsed.data.notifyEmployee ?? mockAbsenceSettings.notifyEmployee,
        rules: { ...mockAbsenceSettings.rules, ...(parsed.data.rules ?? {}) },
      },
      now,
    );
    setMockAbsenceSettings(merged);
    return HttpResponse.json(merged);
  }),

  http.get('/api/v1/absences', ({ request }) => {
    const params = new URL(request.url).searchParams;
    const query = listAbsencesQuerySchema.safeParse({
      from: params.get('from') ?? undefined,
      to: params.get('to') ?? undefined,
      userId: params.get('userId') ?? undefined,
    });
    if (!query.success) return invalid();
    const scope = mockAbsenceScope();
    const items = mockAbsencesInWindow(query.data.from, query.data.to, query.data.userId).map(
      (record) => toMockAbsenceDto(record, scope),
    );
    return HttpResponse.json({ items, nextCursor: null } satisfies AbsenceList);
  }),

  http.post('/api/v1/absences', async ({ request }) => {
    const parsed = createAbsenceBodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return invalid();
    const dto = parsed.data;
    const scope = mockAbsenceScope();
    if (!canAddAbsence(scope, dto.userId, dto.type)) {
      return dto.userId === scope.actorId
        ? fail(403, ErrorCode.ABSENCE_TYPE_NOT_ALLOWED, { type: dto.type })
        : forbidden();
    }
    const canConfirm = canCreateConfirmedAbsence(scope, dto.userId);
    const status = dto.status ?? (canConfirm ? 'confirmed' : 'planned');
    if (status === 'confirmed' && !canConfirm) {
      return fail(403, ErrorCode.ABSENCE_APPROVAL_REQUIRED);
    }
    if (!mockIsActiveUser(dto.userId)) return employeeInvalid('userId', 'inactive');
    const badSubstitute = substituteIssue(dto.userId, dto.substituteId);
    if (badSubstitute) return badSubstitute;
    if (dto.endDate === null) {
      const conflict = openEndedConflict(dto.userId, null);
      if (conflict) return conflict;
    }

    const now = new Date().toISOString();
    const autoSeen =
      status === 'confirmed' && (dto.userId === scope.actorId || dto.type === 'absenteeism');
    const record: MockAbsence = {
      id: nextAbsenceId(),
      userId: dto.userId,
      type: dto.type,
      status,
      startDate: dto.startDate,
      endDate: dto.endDate,
      startTime: dto.startTime ?? null,
      endTime: dto.endTime ?? null,
      comment: dto.comment ? dto.comment : null,
      decisionComment: null,
      decidedById: status === 'confirmed' ? scope.actorId : null,
      decidedAt: status === 'confirmed' ? now : null,
      employeeSeenAt: autoSeen ? now : null,
      employeeSeenTier: autoSeen ? 'confirmed' : null,
      substituteId: dto.substituteId ?? null,
      createdById: scope.actorId,
      createdAt: now,
      updatedAt: now,
    };
    const adjusted =
      status === 'confirmed' ? applyMockVacationAdjust(record, dto.vacationAdjust, now) : [];
    demoAbsences.push(record);
    return HttpResponse.json(
      {
        ...toMockAbsenceDto(record, scope),
        adjusted: adjusted.map((item) => toMockAbsenceDto(item, scope)),
      } satisfies CreateAbsenceResult,
      { status: 201 },
    );
  }),

  http.post('/api/v1/absences/:id/approve', async ({ params, request }) => {
    const record = demoAbsences.find((item) => item.id === String(params.id));
    if (!record) return notFound();
    const scope = mockAbsenceScope();
    if (!canApproveAbsence(scope, record.userId)) return forbidden();
    const parsed = approveAbsenceBodySchema.safeParse(await request.json().catch(() => ({})));
    if (!parsed.success) return invalid();
    if (record.status !== 'planned') return fail(409, ErrorCode.ABSENCE_STATUS_CONFLICT);
    if (parsed.data.vacationAdjust === 'extend' && record.endDate === null) {
      return fail(422, ErrorCode.ABSENCE_PERIOD_INVALID, { reason: 'open_end_not_allowed' });
    }

    const now = new Date().toISOString();
    record.status = 'confirmed';
    record.decidedById = scope.actorId;
    record.decidedAt = now;
    record.updatedAt = now;
    record.employeeSeenAt = record.userId === scope.actorId ? now : null;
    record.employeeSeenTier = record.userId === scope.actorId ? 'confirmed' : null;
    const adjusted = applyMockVacationAdjust(record, parsed.data.vacationAdjust, now);
    return HttpResponse.json({
      ...toMockAbsenceDto(record, scope),
      adjusted: adjusted.map((item) => toMockAbsenceDto(item, scope)),
    } satisfies ApproveAbsenceResult);
  }),

  http.post('/api/v1/absences/:id/reject', async ({ params, request }) => {
    const record = demoAbsences.find((item) => item.id === String(params.id));
    if (!record) return notFound();
    const scope = mockAbsenceScope();
    if (!canApproveAbsence(scope, record.userId)) return forbidden();
    const parsed = rejectAbsenceBodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return invalid();
    if (record.status !== 'planned') return fail(409, ErrorCode.ABSENCE_STATUS_CONFLICT);

    const now = new Date().toISOString();
    record.status = 'rejected';
    record.decisionComment = parsed.data.comment;
    record.decidedById = scope.actorId;
    record.decidedAt = now;
    record.updatedAt = now;
    record.employeeSeenAt = record.userId === scope.actorId ? now : null;
    record.employeeSeenTier = record.userId === scope.actorId ? 'rejected' : null;
    return HttpResponse.json(toMockAbsenceDto(record, scope));
  }),

  http.patch('/api/v1/absences/:id', async ({ params, request }) => {
    const record = demoAbsences.find((item) => item.id === String(params.id));
    if (!record) return notFound();
    const scope = mockAbsenceScope();
    if (!canEditAbsence(scope, record)) return forbidden();
    const parsed = updateAbsenceBodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return invalid();

    const comment = parsed.data.comment === '' ? null : parsed.data.comment;
    const next: MockAbsence = {
      ...record,
      ...parsed.data,
      ...(comment !== undefined ? { comment } : {}),
    };
    if (next.status === 'confirmed' && !canCreateConfirmedAbsence(scope, record.userId)) {
      return fail(403, ErrorCode.ABSENCE_APPROVAL_REQUIRED);
    }
    if (
      next.type !== record.type &&
      !ABSENCE_TYPES[next.type].selfService &&
      !canManageAbsencesOf(scope, record.userId)
    ) {
      return fail(403, ErrorCode.ABSENCE_TYPE_NOT_ALLOWED, { type: next.type });
    }
    const issue = checkAbsencePeriod(next) ?? checkAbsenceTime(next);
    if (issue) return fail(422, ErrorCode.ABSENCE_PERIOD_INVALID, { reason: issue });
    if (next.substituteId !== record.substituteId) {
      const badSubstitute = substituteIssue(record.userId, next.substituteId);
      if (badSubstitute) return badSubstitute;
    }
    if (next.endDate === null) {
      const conflict = openEndedConflict(record.userId, record.id);
      if (conflict) return conflict;
    }
    const now = new Date().toISOString();
    if (next.startDate !== record.startDate || next.type !== record.type) {
      next.employeeSeenAt = null;
      next.employeeSeenTier = null;
    }
    Object.assign(record, next, { updatedAt: now });
    return HttpResponse.json(toMockAbsenceDto(record, scope));
  }),

  http.delete('/api/v1/absences/:id', ({ params }) => {
    const index = demoAbsences.findIndex((item) => item.id === String(params.id));
    const record = demoAbsences[index];
    if (!record) return notFound();
    if (!canEditAbsence(mockAbsenceScope(), record)) return forbidden();
    demoAbsences.splice(index, 1);
    return new HttpResponse(null, { status: 204 });
  }),
];
