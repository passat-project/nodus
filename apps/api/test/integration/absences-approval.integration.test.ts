import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ABSENCE_EVENTS,
  ErrorCode,
  absenceCountersSchema,
  absenceRequestsResponseSchema,
  absenceSettingsSchema,
  approveAbsenceResultSchema,
  currentAbsencesSchema,
  shiftAbsenceDate,
} from '@nodus/contracts';

import { companyDate } from '../../src/core/time/company-time.js';
import { AbsenceRemindersService } from '../../src/modules/absences/reminders/absence-reminders.service.js';
import { setupAbsencesFixture, type AbsencesTestFixture } from './absences-fixtures.js';

/**
 * Интеграционная проверка контура согласования отсутствий (#1485) на реальной БД:
 * - 3 роли: сотрудник, кадровик (`hr`), администратор без `absence.approve` (В2);
 * - создание `planned` vs `403 ABSENCE_APPROVAL_REQUIRED`, изоляция `/current`;
 * - гонка 2 кадровиков на `POST /:id/approve` со ст. 171 ТК РБ (`200 + 409`);
 * - блокировка `PATCH/DELETE` после одобрения `confirmed`;
 * - `POST /:id/reject` с причиной, скрытие на таймлайне, снятие UNIQUE открытого периода;
 * - `POST /requests/seen` + переподсветка при входе в красный порог;
 * - `GET/PATCH /settings` и идемпотентный `AbsenceRemindersService.sweepOnce()`.
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'absences: согласование, кадровик, счётчики и напоминания (#1485)',
  () => {
    let absences: AbsencesTestFixture;
    let fx: AbsencesTestFixture['fx'];
    let employee: AbsencesTestFixture['employee'];
    let hr: AbsencesTestFixture['hr'];
    let admin: AbsencesTestFixture['admin'];
    let add: AbsencesTestFixture['add'];
    let windowOf: AbsencesTestFixture['windowOf'];
    let errorOf: AbsencesTestFixture['errorOf'];
    const today = companyDate(new Date());

    beforeAll(async () => {
      absences = await setupAbsencesFixture();
      ({ fx, employee, hr, admin, add, windowOf, errorOf } = absences);
    }, 120_000);

    afterAll(async () => {
      await fx.prisma.portalSetting.deleteMany({ where: { key: 'absences.settings' } });
      await absences?.cleanup();
    });

    it('3 роли: сотрудник подаёт только planned, админ без approve — без очереди, но ставит confirmed и Прогул', async () => {
      // Сотрудник не может создать `confirmed` напрямую.
      const denied = await fx.api(employee, 'POST', '/absences', {
        body: {
          userId: employee.id,
          type: 'day_off',
          status: 'confirmed',
          startDate: shiftAbsenceDate(today, 1),
          endDate: shiftAbsenceDate(today, 1),
        },
      });
      expect(denied.status).toBe(403);
      expect((await errorOf(denied)).code).toBe(ErrorCode.ABSENCE_APPROVAL_REQUIRED);

      // Сотрудник создаёт срочную заявку на сегодня (`planned`) — не влияет на `/current`.
      const req = await add(employee, {
        userId: employee.id,
        type: 'day_off',
        startDate: today,
        endDate: today,
      });
      expect(req.status).toBe('planned');

      const currentRes = await fx.api(employee, 'GET', '/absences/current');
      const current = currentAbsencesSchema.parse(await currentRes.json());
      expect(current.items.some((i) => i.absenceId === req.id)).toBe(false);

      // У кадровика есть очередь и красный счётчик `inbox.important >= 1`.
      const hrCounters = absenceCountersSchema.parse(
        await (await fx.api(hr, 'GET', '/absences/counters')).json(),
      );
      expect(hrCounters.canApprove).toBe(true);
      expect(hrCounters.inbox.important).toBeGreaterThanOrEqual(1);

      // У админа без `absence.approve` — чужая очередь закрыта и `inbox = 0` (В2).
      const adminCounters = absenceCountersSchema.parse(
        await (await fx.api(admin, 'GET', '/absences/counters')).json(),
      );
      expect(adminCounters.canApprove).toBe(false);
      expect(adminCounters.inbox.important).toBe(0);
      expect((await fx.api(admin, 'GET', '/absences/requests?tab=inbox')).status).toBe(403);

      // Но админ с `absence.manage` может фиксировать «Прогул» и ручной `confirmed`.
      const truancy = await add(admin, {
        userId: employee.id,
        type: 'absenteeism',
        startDate: shiftAbsenceDate(today, -3),
        endDate: shiftAbsenceDate(today, -3),
      });
      expect(truancy.status).toBe('confirmed');
    });

    it('гонка 2 кадровиков на approve со ст. 171 ТК РБ (200 + 409) и блокировка правки confirmed', async () => {
      const vac = await add(hr, {
        userId: employee.id,
        type: 'vacation',
        status: 'confirmed',
        startDate: '2035-06-01',
        endDate: '2035-06-14',
      });
      const sickReq = await add(employee, {
        userId: employee.id,
        type: 'sick',
        startDate: '2035-06-05',
        endDate: '2035-06-07',
      });
      expect(sickReq.status).toBe('planned');

      // В очереди `inbox` вложены пересекающиеся оформленные отпуска.
      const inbox = absenceRequestsResponseSchema.parse(
        await (await fx.api(hr, 'GET', '/absences/requests?tab=inbox&status=planned')).json(),
      );
      const row = inbox.items.find((i) => i.absence.id === sickReq.id);
      expect(row?.overlappingVacations).toHaveLength(1);
      expect(row?.overlappingVacations[0]?.id).toBe(vac.id);

      // Гонка 2 одновременных одобрений: ровно один 200 и один 409 ABSENCE_STATUS_CONFLICT.
      const [r1, r2] = await Promise.all([
        fx.api(hr, 'POST', `/absences/${sickReq.id}/approve`, {
          body: { vacationAdjust: 'extend' },
          key: crypto.randomUUID(),
        }),
        fx.api(hr, 'POST', `/absences/${sickReq.id}/approve`, {
          body: { vacationAdjust: 'extend' },
          key: crypto.randomUUID(),
        }),
      ]);
      const statuses = [r1.status, r2.status].sort((a, b) => a - b);
      expect(statuses).toEqual([200, 409]);

      const okRes = r1.status === 200 ? r1 : r2;
      const errRes = r1.status === 409 ? r1 : r2;
      const approved = approveAbsenceResultSchema.parse(await okRes.json());
      expect(approved.status).toBe('confirmed');
      expect(approved.adjusted).toHaveLength(1);
      expect(approved.adjusted[0]).toMatchObject({ id: vac.id, endDate: '2035-06-17' });
      expect((await errorOf(errRes)).code).toBe(ErrorCode.ABSENCE_STATUS_CONFLICT);

      // Оформленную запись сотрудник больше не может править или удалять.
      expect(
        (
          await fx.api(employee, 'PATCH', `/absences/${sickReq.id}`, {
            body: { comment: 'Нельзя' },
          })
        ).status,
      ).toBe(403);
      expect((await fx.api(employee, 'DELETE', `/absences/${sickReq.id}`)).status).toBe(403);
    });

    it('reject с причиной скрывает запись с графика и снимает блокировку открытого больничного', async () => {
      const openSick = await add(employee, {
        userId: employee.id,
        type: 'sick',
        startDate: '2036-02-01',
        endDate: null,
      });
      // Пустая причина отказа → 400 VALIDATION_FAILED.
      const badReject = await fx.api(hr, 'POST', `/absences/${openSick.id}/reject`, {
        body: { comment: '   ' },
      });
      expect(badReject.status).toBe(400);

      const rejectedRes = await fx.api(hr, 'POST', `/absences/${openSick.id}/reject`, {
        body: { comment: 'Уточните дату открытия листка' },
      });
      expect(rejectedRes.status).toBe(200);

      // Отклонённая запись не отображается на таймлайне.
      const yearItems = await windowOf(employee, employee.id, 2036);
      expect(yearItems.some((i) => i.id === openSick.id)).toBe(false);

      // Новый открытый больничный создаётся без 409 конфликта (частичный UNIQUE исключает rejected).
      const openSick2 = await add(employee, {
        userId: employee.id,
        type: 'sick',
        startDate: '2036-02-02',
        endDate: null,
      });
      expect(openSick2.endDate).toBeNull();
      // Закрываем, чтобы не мешать дальнейшим проверкам.
      await fx.api(employee, 'DELETE', `/absences/${openSick2.id}`);
    });

    it('POST /requests/seen гасит счётчик и переподсвечивает при входе в красный порог', async () => {
      // Гасим всё накопленное ранее у сотрудника.
      const clearRes = await fx.api(employee, 'POST', '/absences/requests/seen', {
        body: { all: true },
      });
      expect(clearRes.status).toBe(204);

      // 1. Самосозданная заявка в окне напоминания (через 12 дней) сразу считается
      // просмотренной самим автором — ложный счётчик не загорается (#1485 приёмка).
      const selfVac = await add(employee, {
        userId: employee.id,
        type: 'vacation',
        startDate: shiftAbsenceDate(today, 12),
        endDate: shiftAbsenceDate(today, 16),
      });
      const afterSelfCreate = absenceCountersSchema.parse(
        await (await fx.api(employee, 'GET', '/absences/counters')).json(),
      );
      expect(afterSelfCreate.mine.normal).toBe(0);
      expect(afterSelfCreate.mine.important).toBe(0);

      // 2. Дальний отпуск (через 30 дней → вне окна) после приближения к окну напоминания
      // (через 12 дней → planned_normal) зажигает серый счётчик, а `POST /requests/seen` гасит его.
      const soonVac = await add(employee, {
        userId: employee.id,
        type: 'vacation',
        startDate: shiftAbsenceDate(today, 30),
        endDate: shiftAbsenceDate(today, 34),
      });
      await fx.prisma.absence.update({
        where: { id: soonVac.id },
        data: { startDate: new Date(`${shiftAbsenceDate(today, 12)}T00:00:00.000Z`) },
      });

      const beforeSeen = absenceCountersSchema.parse(
        await (await fx.api(employee, 'GET', '/absences/counters')).json(),
      );
      expect(beforeSeen.mine.normal).toBeGreaterThanOrEqual(1);

      const seenRes = await fx.api(employee, 'POST', '/absences/requests/seen', {
        body: { ids: [soonVac.id] },
      });
      expect(seenRes.status).toBe(204);

      const afterSeen = absenceCountersSchema.parse(
        await (await fx.api(employee, 'GET', '/absences/counters')).json(),
      );
      expect(afterSeen.mine.normal).toBe(0);
      expect(afterSeen.mine.important).toBe(0);

      // 3. Сдвигаем дату в БД в красный порог (завтра) — tier меняется на `planned_urgent` без крона.
      await fx.prisma.absence.update({
        where: { id: soonVac.id },
        data: { startDate: new Date(`${shiftAbsenceDate(today, 1)}T00:00:00.000Z`) },
      });
      const urgentAfter = absenceCountersSchema.parse(
        await (await fx.api(employee, 'GET', '/absences/counters')).json(),
      );
      expect(urgentAfter.mine.important).toBe(1);

      // Убираем вспомогательную самосозданную заявку, чтобы не мешала последующим тестам.
      await fx.api(employee, 'DELETE', `/absences/${selfVac.id}`);
    });

    it('GET/PATCH /settings и идемпотентный sweepOnce() BullMQ-напоминаний', async () => {
      // Сотруднику запрещено менять настройки.
      const empPatch = await fx.api(employee, 'PATCH', '/absences/settings', {
        body: { notifyEmployee: false },
      });
      expect(empPatch.status).toBe(403);

      const hrPatch = await fx.api(hr, 'PATCH', '/absences/settings', {
        body: { rules: { vacation: { reminderDays: 25, urgentWorkdays: 3 } } },
      });
      expect(hrPatch.status).toBe(200);
      const saved = absenceSettingsSchema.parse(await hrPatch.json());
      expect(saved.rules.vacation.reminderDays).toBe(25);

      // Создаём дальний отпуск (через 24 дня), сбрасываем метку напоминания для проверки sweepOnce.
      const vac = await add(employee, {
        userId: employee.id,
        type: 'vacation',
        startDate: shiftAbsenceDate(today, 24),
        endDate: shiftAbsenceDate(today, 28),
      });
      await fx.prisma.absence.update({
        where: { id: vac.id },
        data: { reminderSentAt: null, dueReminderSentAt: null },
      });

      const reminders = fx.app.get(AbsenceRemindersService);
      await reminders.sweepOnce(new Date());
      const eventsFirst = await fx.prisma.event.findMany({
        where: { aggregateType: 'absence', aggregateId: vac.id, type: ABSENCE_EVENTS.REMINDER },
      });
      expect(eventsFirst).toHaveLength(1);

      // Повторный прогон не создаёт дубль напоминания.
      await reminders.sweepOnce(new Date());
      const eventsSecond = await fx.prisma.event.findMany({
        where: { aggregateType: 'absence', aggregateId: vac.id, type: ABSENCE_EVENTS.REMINDER },
      });
      expect(eventsSecond).toHaveLength(1);
    });
  },
);
