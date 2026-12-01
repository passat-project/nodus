import { http, HttpResponse } from 'msw';
import {
  ABSENCE_TYPES,
  ErrorCode,
  canAddAbsence,
  canEditAbsence,
  canManageAbsencesOf,
  checkAbsencePeriod,
  checkAbsenceTime,
  createAbsenceBodySchema,
  listAbsencesQuerySchema,
  planVacationAdjust,
  updateAbsenceBodySchema,
  type AbsenceList,
  type AbsenceManageScope,
  type CreateAbsenceResult,
} from '@nodus/contracts';

import { demoAbsences, nextAbsenceId, type MockAbsence } from '../../mocks/data/absences.js';
import {
  mockAbsenceScope,
  mockAbsencesInWindow,
  mockCurrentAbsences,
  mockIsActiveUser,
  mockOpenEnded,
  toMockAbsenceDto,
} from './absences-mock-model.js';

/**
 * MSW-домен `absences` (#1097): график и статусы «кого сейчас нет» на
 * демо-данных. Контракт и отказы — как у сервера (тела — safeParse схемами
 * contracts, права и правила периода — функциями контрактов), чтобы экран,
 * принятый на моках, не расходился с живым API.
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

export const absencesHandlers = [
  // Буквальные сегменты — раньше параметрического `:id` (MSW матчит по порядку).
  // История в демо-режиме пуста: журнал живёт на сервере (`absence_history`).
  http.get('/api/v1/absences/history', () => HttpResponse.json([])),
  http.get('/api/v1/absences/current', () =>
    HttpResponse.json(mockCurrentAbsences(mockAbsenceScope())),
  ),

  http.get('/api/v1/absences/scope', () => {
    const scope = mockAbsenceScope();
    return HttpResponse.json({
      all: scope.all,
      subordinateIds: [...scope.subordinateIds],
    } satisfies AbsenceManageScope);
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
    if (!mockIsActiveUser(dto.userId)) return employeeInvalid('userId', 'inactive');
    const badSubstitute = substituteIssue(dto.userId, dto.substituteId);
    if (badSubstitute) return badSubstitute;
    if (dto.endDate === null) {
      const conflict = openEndedConflict(dto.userId, null);
      if (conflict) return conflict;
    }

    const now = new Date().toISOString();
    const record: MockAbsence = {
      id: nextAbsenceId(),
      userId: dto.userId,
      type: dto.type,
      status: dto.status ?? 'confirmed',
      startDate: dto.startDate,
      endDate: dto.endDate,
      startTime: dto.startTime ?? null,
      endTime: dto.endTime ?? null,
      comment: dto.comment ? dto.comment : null,
      substituteId: dto.substituteId ?? null,
      createdById: scope.actorId,
      createdAt: now,
      updatedAt: now,
    };
    // Больничный поверх отпуска (ст. 171 ТК РБ) — та же функция, что на сервере.
    const adjusted: MockAbsence[] = [];
    if (record.type === 'sick' && dto.vacationAdjust) {
      const vacations = mockAbsencesInWindow(
        record.startDate,
        record.endDate ?? record.startDate,
        record.userId,
      ).filter((item) => item.type === 'vacation');
      for (const shift of planVacationAdjust(dto.vacationAdjust, record, vacations)) {
        const vacation = demoAbsences.find((item) => item.id === shift.id);
        if (!vacation) continue;
        vacation.endDate = shift.endDate;
        vacation.updatedAt = now;
        adjusted.push(vacation);
      }
    }
    demoAbsences.push(record);
    return HttpResponse.json(
      {
        ...toMockAbsenceDto(record, scope),
        adjusted: adjusted.map((item) => toMockAbsenceDto(item, scope)),
      } satisfies CreateAbsenceResult,
      { status: 201 },
    );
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
    Object.assign(record, next, { updatedAt: new Date().toISOString() });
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
