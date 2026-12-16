import { ABSENCE_EVENTS, NOTIFICATION_EVENTS, type DomainEvent } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { AbsenceNotificationsHandler } from './absence-notifications.handler.js';

const ABSENCE_ID = '00000000-0000-4000-8000-000000000101';
const EMPLOYEE = '00000000-0000-4000-8000-000000000001';
const HR_1 = '00000000-0000-4000-8000-000000000010';
const HR_2 = '00000000-0000-4000-8000-000000000011';

/** Собирает доменное событие отсутствия для тестов обработчика. */
function makeEvent(
  type: string,
  payload: Record<string, unknown>,
  actorId: string | null = EMPLOYEE,
): DomainEvent<Record<string, unknown>> {
  return {
    id: '00000000-0000-4000-8000-000000000999',
    type,
    actorId,
    payload,
    createdAt: '2026-12-15T08:30:00.000Z',
  };
}

/** Создаёт экземпляр обработчика с моками репозитория, профиля, флагов и outbox. */
function setup(options: { enabled?: boolean; employeeName?: string } = {}) {
  const createFromEvent = vi.fn(async (rows: Array<Record<string, unknown>>) =>
    rows.map((row, idx) => ({ ...row, seq: BigInt(100 + idx) })),
  );
  const recordDeliveriesBatch = vi.fn(async () => undefined);
  const eventBus = { emit: vi.fn(async () => undefined) };
  const featureFlags = { isEnabled: vi.fn(async () => options.enabled ?? true) };
  const notifications = {
    shouldDeliver: vi.fn(async () => true),
    shouldDeliverBatch: vi.fn(async (items: ReadonlyArray<unknown>) => items.map(() => true)),
    purgeBySource: vi.fn(async () => 0),
  };
  const userProfiles = {
    findRefs: vi.fn(async (ids: string[]) =>
      ids.map((id) => ({
        id,
        displayName: options.employeeName ?? 'Иванов Иван',
        avatarUrl: null,
      })),
    ),
  };
  const logger = { setContext: vi.fn(), warn: vi.fn() };

  const handler = new AbsenceNotificationsHandler(
    { createFromEvent, recordDeliveriesBatch } as never,
    { run: (fn: (tx: unknown) => Promise<unknown>) => fn({}) } as never,
    eventBus as never,
    featureFlags as never,
    notifications as never,
    userProfiles as never,
    logger as never,
  );
  return { handler, createFromEvent, eventBus, userProfiles, logger, notifications };
}

describe('AbsenceNotificationsHandler (#1485)', () => {
  it('REQUESTED и REQUESTED_URGENT: шлют кадровикам, пропускают actorId и форматируют период', async () => {
    const req = setup();
    await req.handler.handle(
      makeEvent(
        ABSENCE_EVENTS.REQUESTED,
        {
          absenceId: ABSENCE_ID,
          userId: EMPLOYEE,
          type: 'vacation',
          startDate: '2026-12-20',
          endDate: '2026-12-30',
          recipientIds: [EMPLOYEE, HR_1, HR_2, HR_1],
        },
        EMPLOYEE,
      ),
    );
    const reqRows = req.createFromEvent.mock.calls[0]![0];
    expect(reqRows.map((r) => ({ userId: r.user_id, kind: r.kind, priority: r.priority }))).toEqual(
      [
        { userId: HR_1, kind: 'absence.requested', priority: 'medium' },
        { userId: HR_2, kind: 'absence.requested', priority: 'medium' },
      ],
    );
    expect(reqRows[0]).toMatchObject({
      source_type: 'absence',
      source_id: ABSENCE_ID,
      subject_title: 'Иванов Иван: Трудовой отпуск, 20.12.2026 – 30.12.2026',
    });
    expect(reqRows[0]!.preview).toBe('Новая заявка на отсутствие требует рассмотрения');
    expect(req.eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      NOTIFICATION_EVENTS.DISPATCH_BATCH,
      expect.anything(),
      expect.anything(),
    );

    const urgent = setup();
    await urgent.handler.handle(
      makeEvent(
        ABSENCE_EVENTS.REQUESTED_URGENT,
        {
          absenceId: ABSENCE_ID,
          userId: EMPLOYEE,
          type: 'day_off',
          startDate: '2026-12-16',
          endDate: '2026-12-16',
          recipientIds: [HR_1],
        },
        EMPLOYEE,
      ),
    );
    const urgentRows = urgent.createFromEvent.mock.calls[0]![0];
    expect(urgentRows).toHaveLength(1);
    expect(urgentRows[0]).toMatchObject({
      user_id: HR_1,
      kind: 'absence.requested_urgent',
      priority: 'high',
      subject_title: 'Иванов Иван: Отгул, 16.12.2026',
      preview: 'Срочная заявка на отсутствие требует рассмотрения',
    });
  });

  it('APPROVED и REJECTED: уведомляют сотрудника с причиной отказа и пропускают self-actor', async () => {
    const approved = setup();
    await approved.handler.handle(
      makeEvent(
        ABSENCE_EVENTS.APPROVED,
        {
          absenceId: ABSENCE_ID,
          userId: EMPLOYEE,
          type: 'vacation',
          startDate: '2027-01-10',
          endDate: '2027-01-20',
          decisionComment: null,
        },
        HR_1,
      ),
    );
    expect(approved.createFromEvent.mock.calls[0]![0][0]).toMatchObject({
      user_id: EMPLOYEE,
      kind: 'absence.approved',
      priority: 'medium',
      subject_title: 'Трудовой отпуск, 10.01.2027 – 20.01.2027',
      preview: 'Заявка на отсутствие одобрена',
    });

    // Если кадровик одобрил сам себе — уведомление не создаётся.
    const selfApproved = setup();
    await selfApproved.handler.handle(
      makeEvent(
        ABSENCE_EVENTS.APPROVED,
        {
          absenceId: ABSENCE_ID,
          userId: HR_1,
          type: 'vacation',
          startDate: '2027-01-10',
          endDate: '2027-01-20',
        },
        HR_1,
      ),
    );
    expect(selfApproved.createFromEvent).not.toHaveBeenCalled();

    const rejected = setup();
    await rejected.handler.handle(
      makeEvent(
        ABSENCE_EVENTS.REJECTED,
        {
          absenceId: ABSENCE_ID,
          userId: EMPLOYEE,
          type: 'unpaid',
          startDate: '2027-02-01',
          endDate: null,
          decisionComment: 'Совпадает со сдачей объекта',
        },
        HR_1,
      ),
    );
    expect(rejected.createFromEvent.mock.calls[0]![0][0]).toMatchObject({
      user_id: EMPLOYEE,
      kind: 'absence.rejected',
      priority: 'high',
      subject_title: 'Отпуск за свой счёт, 01.02.2027',
      preview: 'Заявка на отсутствие отклонена: Совпадает со сдачей объекта',
    });
  });

  it('REMINDER: рассылает HR и сотруднику по notifyEmployee без дублей userId', async () => {
    const normal = setup();
    await normal.handler.handle(
      makeEvent(
        ABSENCE_EVENTS.REMINDER,
        {
          absenceId: ABSENCE_ID,
          userId: EMPLOYEE,
          type: 'vacation',
          startDate: '2026-12-30',
          endDate: '2027-01-05',
          urgency: 'normal',
          recipientIds: [HR_1, EMPLOYEE, HR_1, HR_2],
          notifyEmployee: true,
        },
        null,
      ),
    );
    const normalRows = normal.createFromEvent.mock.calls[0]![0];
    expect(
      normalRows.map((r) => ({
        userId: r.user_id,
        kind: r.kind,
        priority: r.priority,
        actor: r.actor_id,
      })),
    ).toEqual([
      { userId: HR_1, kind: 'absence.reminder_hr', priority: 'medium', actor: null },
      { userId: HR_2, kind: 'absence.reminder_hr', priority: 'medium', actor: null },
      { userId: EMPLOYEE, kind: 'absence.reminder_employee', priority: 'medium', actor: null },
    ]);

    const urgentNoEmployee = setup();
    await urgentNoEmployee.handler.handle(
      makeEvent(
        ABSENCE_EVENTS.REMINDER,
        {
          absenceId: ABSENCE_ID,
          userId: EMPLOYEE,
          type: 'vacation',
          startDate: '2026-12-17',
          endDate: '2026-12-20',
          urgency: 'urgent',
          recipientIds: [HR_1],
          notifyEmployee: false,
        },
        null,
      ),
    );
    const urgentRows = urgentNoEmployee.createFromEvent.mock.calls[0]![0];
    expect(urgentRows).toHaveLength(1);
    expect(urgentRows[0]).toMatchObject({
      user_id: HR_1,
      kind: 'absence.reminder_urgent',
      priority: 'high',
      actor_id: null,
      subject_title: 'Иванов Иван: Трудовой отпуск, 17.12.2026 – 20.12.2026',
      preview: 'Требуется срочное оформление отсутствия',
    });
  });

  it('молчит при выключенном флаге notifications и невалидном payload', async () => {
    const disabled = setup({ enabled: false });
    await disabled.handler.handle(
      makeEvent(
        ABSENCE_EVENTS.APPROVED,
        {
          absenceId: ABSENCE_ID,
          userId: EMPLOYEE,
          type: 'vacation',
          startDate: '2026-12-20',
          endDate: '2026-12-25',
        },
        HR_1,
      ),
    );
    expect(disabled.createFromEvent).not.toHaveBeenCalled();

    const invalid = setup();
    await invalid.handler.handle(makeEvent(ABSENCE_EVENTS.REMINDER, { absenceId: 'bad' }, null));
    expect(invalid.createFromEvent).not.toHaveBeenCalled();
    expect(invalid.logger.warn).toHaveBeenCalled();
  });

  it('DELETED: чистит все уведомления по удалённому отсутствию через purgeBySource (#1485) и молчит при выключенном флаге', async () => {
    const ctx = setup();
    await ctx.handler.handle(
      makeEvent(ABSENCE_EVENTS.DELETED, { absenceId: ABSENCE_ID, userId: EMPLOYEE }, HR_1),
    );
    expect(ctx.notifications.purgeBySource).toHaveBeenCalledWith('absence', ABSENCE_ID);
    expect(ctx.createFromEvent).not.toHaveBeenCalled();

    const disabled = setup({ enabled: false });
    await disabled.handler.handle(
      makeEvent(ABSENCE_EVENTS.DELETED, { absenceId: ABSENCE_ID, userId: EMPLOYEE }, HR_1),
    );
    expect(disabled.notifications.purgeBySource).not.toHaveBeenCalled();
  });
});
