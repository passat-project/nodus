import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ABSENCE_EVENTS,
  ErrorCode,
  absenceManageScopeSchema,
  absenceSchema,
  currentAbsencesSchema,
} from '@nodus/contracts';

import { FeatureFlagService } from '../../src/core/feature-flags/feature-flag.service.js';
import { companyDate } from '../../src/core/time/company-time.js';
import { setupAbsencesFixture, type AbsencesTestFixture } from './absences-fixtures.js';
import { waitForAudit } from './audit-test-utils.js';

/**
 * Отсутствия на живом HTTP (#1097): критерии приёмки «своё ведёт сам
 * сотрудник, подчинённых — руководитель, всех — отдел кадров; без права
 * сервер отказывает», больничный поверх отпуска одной транзакцией, один
 * открытый период на сотрудника, приватность причины и комментария, события
 * outbox без персональных подробностей, аудит, идемпотентность, флаг модуля.
 * Тот же прогон — бут-гейт DI: AppModule поднимается с AbsencesModule.
 */
describe.skipIf(!process.env.DATABASE_URL)('absences: график и права (integration)', () => {
  let absences: AbsencesTestFixture;
  let fx: AbsencesTestFixture['fx'];
  let employee: AbsencesTestFixture['employee'];
  let head: AbsencesTestFixture['head'];
  let hr: AbsencesTestFixture['hr'];
  let stranger: AbsencesTestFixture['stranger'];
  let add: AbsencesTestFixture['add'];
  let windowOf: AbsencesTestFixture['windowOf'];
  let errorOf: AbsencesTestFixture['errorOf'];

  beforeAll(async () => {
    absences = await setupAbsencesFixture();
    ({ fx, employee, head, hr, stranger, add, windowOf, errorOf } = absences);
  }, 120_000);

  afterAll(async () => {
    await absences?.cleanup();
  });

  it('сотрудник ведёт своё отсутствие сам; посторонний видит без подробностей и не правит', async () => {
    const absence = await add(employee, {
      userId: employee.id,
      type: 'vacation',
      startDate: '2031-03-10',
      endDate: '2031-03-23',
      comment: 'Семейные обстоятельства',
    });
    expect(absence).toMatchObject({
      userId: employee.id,
      status: 'planned',
      comment: 'Семейные обстоятельства',
      canEdit: true,
      adjusted: [],
    });
    expect(absence.createdBy?.id).toBe(employee.id);

    // Событие — в outbox той же транзакцией; ни причины, ни комментария в нём нет.
    const events = await fx.prisma.event.findMany({
      where: { aggregateType: 'absence', aggregateId: absence.id },
      select: { type: true, payload: true },
    });
    expect(events).toEqual([
      { type: ABSENCE_EVENTS.CREATED, payload: { absenceId: absence.id, userId: employee.id } },
    ]);
    const audit = await waitForAudit(() =>
      fx.prisma.auditLog.findFirst({ where: { action: 'absence.create', entityId: absence.id } }),
    );
    expect(audit.actorId).toBe(employee.id);

    const [seen] = await windowOf(stranger, employee.id, 2031);
    expect(seen).toMatchObject({ id: absence.id, type: 'vacation', comment: null, canEdit: false });
    expect(seen?.createdBy).toBeNull();

    const foreignPatch = await fx.api(stranger, 'PATCH', `/absences/${absence.id}`, {
      body: { endDate: '2031-03-30' },
    });
    expect(foreignPatch.status).toBe(403);
    expect((await errorOf(foreignPatch)).code).toBe(ErrorCode.FORBIDDEN);
    expect((await fx.api(stranger, 'DELETE', `/absences/${absence.id}`)).status).toBe(403);

    // Боль Битрикса: своё отсутствие сотрудник продлевает и удаляет без администратора.
    const patched = await fx.api(employee, 'PATCH', `/absences/${absence.id}`, {
      body: { endDate: '2031-03-25' },
    });
    expect(patched.status).toBe(200);
    expect(absenceSchema.parse(await patched.json()).endDate).toBe('2031-03-25');

    expect((await fx.api(employee, 'DELETE', `/absences/${absence.id}`)).status).toBe(204);
    expect(await windowOf(employee, employee.id, 2031)).toEqual([]);
    const types = await fx.prisma.event.findMany({
      where: { aggregateType: 'absence', aggregateId: absence.id },
      select: { type: true },
      orderBy: { seq: 'asc' },
    });
    expect(types.map((event) => event.type)).toEqual([
      ABSENCE_EVENTS.CREATED,
      ABSENCE_EVENTS.UPDATED,
      ABSENCE_EVENTS.DELETED,
    ]);
  });

  it('прогул ставит только отдел кадров; постороннему причина и комментарий не видны', async () => {
    const own = await fx.api(employee, 'POST', '/absences', {
      body: {
        userId: employee.id,
        type: 'absenteeism',
        startDate: '2031-05-12',
        endDate: '2031-05-12',
      },
    });
    expect(own.status).toBe(403);
    expect(await errorOf(own)).toMatchObject({
      code: ErrorCode.ABSENCE_TYPE_NOT_ALLOWED,
      details: { type: 'absenteeism' },
    });

    const truancy = await add(hr, {
      userId: employee.id,
      type: 'absenteeism',
      startDate: '2031-05-12',
      endDate: '2031-05-13',
      comment: 'Не вышла на работу, объяснительная запрошена',
    });

    const [forStranger] = await windowOf(stranger, employee.id, 2031);
    expect(forStranger).toMatchObject({ id: truancy.id, type: 'other', comment: null });
    const [forEmployee] = await windowOf(employee, employee.id, 2031);
    // Сама сотрудница причину видит, но запись кадров изменить не может.
    expect(forEmployee).toMatchObject({ type: 'absenteeism', canEdit: false });
    expect(forEmployee?.comment).toContain('объяснительная');
    const [forHr] = await windowOf(hr, employee.id, 2031);
    expect(forHr).toMatchObject({ type: 'absenteeism', canEdit: true });

    const denied = await fx.api(employee, 'DELETE', `/absences/${truancy.id}`);
    expect(denied.status).toBe(403);
  });

  it('руководитель ведёт отсутствия подчинённых, но не чужих сотрудников', async () => {
    const trip = await add(head, {
      userId: employee.id,
      type: 'business_trip',
      startDate: '2031-07-01',
      endDate: '2031-07-04',
      substituteId: stranger.id,
    });
    expect(trip.substitute?.id).toBe(stranger.id);
    expect(trip.canEdit).toBe(true);

    const foreign = await fx.api(head, 'POST', '/absences', {
      body: {
        userId: stranger.id,
        type: 'day_off',
        startDate: '2031-07-01',
        endDate: '2031-07-01',
      },
    });
    expect(foreign.status).toBe(403);
    expect((await errorOf(foreign)).code).toBe(ErrorCode.FORBIDDEN);

    // Область ведения для интерфейса: у руководителя — подчинённые, у кадров — все + canApprove.
    const scopeOf = async (actor: typeof head) =>
      absenceManageScopeSchema.parse(await (await fx.api(actor, 'GET', '/absences/scope')).json());
    expect(await scopeOf(head)).toEqual({
      all: false,
      subordinateIds: [employee.id],
      canApprove: false,
    });
    expect(await scopeOf(hr)).toEqual({ all: true, subordinateIds: [], canApprove: true });
    expect(await scopeOf(employee)).toEqual({ all: false, subordinateIds: [], canApprove: false });

    // Запись, внесённую самой сотрудницей, руководитель тоже может поправить.
    const own = await add(employee, {
      userId: employee.id,
      type: 'day_off',
      startDate: '2031-07-10',
      endDate: '2031-07-10',
    });
    const moved = await fx.api(head, 'PATCH', `/absences/${own.id}`, {
      body: { startDate: '2031-07-11', endDate: '2031-07-11' },
    });
    expect(moved.status).toBe(200);
    expect(absenceSchema.parse(await moved.json())).toMatchObject({
      startDate: '2031-07-11',
      endDate: '2031-07-11',
    });
  });

  it('больничный в отпуске: отпуск продлевается в той же транзакции (ст. 171 ТК РБ)', async () => {
    const vacation = await add(hr, {
      userId: stranger.id,
      type: 'vacation',
      startDate: '2032-03-01',
      endDate: '2032-03-14',
    });
    const sick = await add(hr, {
      userId: stranger.id,
      type: 'sick',
      startDate: '2032-03-05',
      endDate: '2032-03-07',
      vacationAdjust: 'extend',
    });
    expect(sick.adjusted).toHaveLength(1);
    expect(sick.adjusted[0]).toMatchObject({ id: vacation.id, endDate: '2032-03-17' });

    const items = await windowOf(hr, stranger.id, 2032);
    expect(items.map((item) => [item.type, item.startDate, item.endDate])).toEqual([
      ['vacation', '2032-03-01', '2032-03-17'],
      ['sick', '2032-03-05', '2032-03-07'],
    ]);
    const vacationEvents = await fx.prisma.event.findMany({
      where: { aggregateType: 'absence', aggregateId: vacation.id },
      select: { type: true },
      orderBy: { seq: 'asc' },
    });
    expect(vacationEvents.map((event) => event.type)).toEqual([
      ABSENCE_EVENTS.CREATED,
      ABSENCE_EVENTS.UPDATED,
    ]);
  });

  it('больничный без даты окончания — один на сотрудника; он же статус «сегодня»', async () => {
    const today = companyDate(new Date());
    const open = await add(hr, {
      userId: stranger.id,
      type: 'sick',
      startDate: today,
      endDate: null,
    });
    const second = await fx.api(hr, 'POST', '/absences', {
      body: { userId: stranger.id, type: 'sick', startDate: today, endDate: null },
    });
    expect(second.status).toBe(409);
    expect(await errorOf(second)).toMatchObject({
      code: ErrorCode.ABSENCE_OPEN_ENDED_CONFLICT,
      details: { absenceId: open.id },
    });

    const res = await fx.api(employee, 'GET', '/absences/current');
    expect(res.status).toBe(200);
    const current = currentAbsencesSchema.parse(await res.json());
    expect(current.today).toBe(today);
    expect(current.items.find((item) => item.userId === stranger.id)).toMatchObject({
      absenceId: open.id,
      type: 'sick',
      state: 'active',
      endDate: null,
    });
  });

  it('повтор запроса с тем же ключом идемпотентности не создаёт дубль', async () => {
    const body = {
      userId: employee.id,
      type: 'study',
      startDate: '2033-02-01',
      endDate: '2033-02-10',
    };
    const key = crypto.randomUUID();
    const first = await add(employee, body, key);
    const repeat = await add(employee, body, key);
    expect(repeat.id).toBe(first.id);
    expect(await windowOf(employee, employee.id, 2033)).toHaveLength(1);
  });

  it('отказы: форма периода, окно графика, выключенный модуль', async () => {
    const reversed = await fx.api(employee, 'POST', '/absences', {
      body: {
        userId: employee.id,
        type: 'day_off',
        startDate: '2033-06-10',
        endDate: '2033-06-01',
      },
    });
    expect(reversed.status).toBe(400);
    expect((await errorOf(reversed)).code).toBe(ErrorCode.VALIDATION_FAILED);

    const dayOff = await add(employee, {
      userId: employee.id,
      type: 'day_off',
      startDate: '2033-06-10',
      endDate: '2033-06-10',
    });
    // Правка сверяет ИТОГОВЫЙ период: новое начало позже прежнего окончания.
    const broken = await fx.api(employee, 'PATCH', `/absences/${dayOff.id}`, {
      body: { startDate: '2033-06-20' },
    });
    expect(broken.status).toBe(422);
    expect(await errorOf(broken)).toMatchObject({
      code: ErrorCode.ABSENCE_PERIOD_INVALID,
      details: { reason: 'end_before_start' },
    });

    const wide = await fx.api(employee, 'GET', '/absences?from=2033-01-01&to=2034-06-30');
    expect(wide.status).toBe(400);

    // Флаг модуля (I10): выключенный модуль отвечает как несуществующий.
    const flags = fx.app.get(FeatureFlagService);
    await flags.setEnabled('absences', false);
    try {
      expect((await fx.api(employee, 'GET', '/absences/current')).status).toBe(404);
    } finally {
      await flags.setEnabled('absences', true);
    }
    expect((await fx.api(employee, 'GET', '/absences/current')).status).toBe(200);
  });
});
