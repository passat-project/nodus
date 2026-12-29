import { WORKFLOW_EVENTS, type DomainEvent } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { WorkflowStepNoticeHandler } from './workflow-step-notice.handler.js';

const ACTOR = '00000000-0000-4000-8000-000000000101';
const RECIPIENT_A = '00000000-0000-4000-8000-000000000102';
const RECIPIENT_B = '00000000-0000-4000-8000-000000000103';
const RECORD = '00000000-0000-4000-8000-000000000104';
const BUTTON = '00000000-0000-4000-8000-000000000105';

const payload = {
  recordKind: 'task' as const,
  recordId: RECORD,
  recipientIds: [RECIPIENT_A, RECIPIENT_B, ACTOR],
  text: 'Проверьте комплект документов',
  via: {
    kind: 'step' as const,
    buttonKind: 'transition' as const,
    buttonId: BUTTON,
    buttonName: 'Выдано в печать',
    sourceKind: 'task' as const,
    sourceId: RECORD,
    actorId: ACTOR,
    cascade: false,
  },
};

function event(overrides: Record<string, unknown> = {}): DomainEvent<Record<string, unknown>> {
  return {
    id: '00000000-0000-4000-8000-000000000109',
    type: WORKFLOW_EVENTS.STEP_NOTICE,
    actorId: ACTOR,
    payload: { ...payload, ...overrides },
    createdAt: new Date().toISOString(),
  };
}

/** Строка журнала, которую вернул бы INSERT … RETURNING. */
function row(id: string, userId: string) {
  return {
    id,
    seq: 7n,
    user_id: userId,
    priority: 'medium',
    kind: 'step_notice',
    source_type: 'task',
    source_id: RECORD,
    source_seq: 0n,
    actor_id: ACTOR,
    preview: payload.text,
    urgent_text: null,
    conversation_id: null,
    conversation_title: null,
    message_id: null,
    thread_root_id: null,
    created_at: new Date(),
    read_at: null,
    ack_at: null,
    repeats_stopped_at: null,
  };
}

function setup(
  options: {
    created?: ReturnType<typeof row>[];
    enabled?: boolean;
    shouldDeliver?: boolean;
    failClosedNoPorts?: boolean;
  } = {},
) {
  const createFromEvent = vi.fn<
    (rows: Array<Record<string, unknown>>, tx?: unknown) => Promise<unknown[]>
  >(async () => options.created ?? [row('n-1', RECIPIENT_A), row('n-2', RECIPIENT_B)]);
  const eventBus = { emit: vi.fn(async () => void 0) };
  const logger = { setContext: vi.fn(), warn: vi.fn() };
  const notifications = {
    shouldDeliver: vi.fn(async () => options.shouldDeliver ?? true),
  };
  const roles = { effectivePermissions: vi.fn(async () => []) };
  const tasks = { visibleTaskIds: vi.fn(async (ids: readonly string[]) => new Set(ids)) };
  const letters = { visibleLetterIds: vi.fn(async (ids: readonly string[]) => new Set(ids)) };
  const projects = {
    refsFor: vi.fn(async (_a: unknown, ids: readonly string[]) => ids.map((id) => ({ id }))),
  };
  const handler = new WorkflowStepNoticeHandler(
    { createFromEvent } as never,
    { run: (fn: (tx: unknown) => unknown) => fn({}) } as never,
    eventBus as never,
    { isEnabled: vi.fn(async () => options.enabled ?? true) } as never,
    logger as never,
    notifications as never,
    ...(options.failClosedNoPorts
      ? []
      : [roles as never, tasks as never, letters as never, projects as never]),
  );
  return { handler, createFromEvent, eventBus, logger, notifications };
}

describe('шаг «Уведомить» (#634): уведомление по записи', () => {
  it('пишет строку каждому получателю, кроме нажавшего, и просит доставку', async () => {
    const { handler, createFromEvent, eventBus } = setup();
    await handler.handle(event());

    const rows = createFromEvent.mock.calls[0]![0];
    expect(rows.map((r) => r.user_id)).toEqual([RECIPIENT_A, RECIPIENT_B]);
    expect(rows[0]).toMatchObject({
      kind: 'step_notice',
      priority: 'medium',
      source_type: 'task',
      source_id: RECORD,
      actor_id: ACTOR,
      preview: payload.text,
    });
    expect(eventBus.emit).toHaveBeenCalledTimes(2);
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      'notification.dispatch_requested',
      expect.objectContaining({
        snapshot: expect.objectContaining({ silent: false }),
      }),
      expect.anything(),
    );
  });

  it('ставит silent: true при активном режиме «Не беспокоить» (BIZ-07)', async () => {
    const { handler, eventBus, notifications } = setup({ shouldDeliver: false });
    await handler.handle(event());

    expect(notifications.shouldDeliver).toHaveBeenCalledWith(
      RECIPIENT_A,
      'medium',
      undefined,
      { kind: 'step_notice', sourceType: 'task' },
      expect.anything(),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      'notification.dispatch_requested',
      expect.objectContaining({
        snapshot: expect.objectContaining({ userId: RECIPIENT_A, silent: true }),
      }),
      expect.anything(),
    );
  });

  it('не дублирует и проверяет поля снимка', async () => {
    const { handler, eventBus } = setup();
    await handler.handle(event());
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      'notification.dispatch_requested',
      expect.objectContaining({
        snapshot: expect.objectContaining({
          notificationId: 'n-1',
          userId: RECIPIENT_A,
          kind: 'step_notice',
          priority: 'medium',
          sourceId: RECORD,
          sourceType: 'task',
          preview: payload.text,
        }),
        attempt: 0,
        seq: 7,
      }),
      expect.objectContaining({ aggregateType: 'notification', aggregateId: 'n-1' }),
    );
  });

  it('письмо-источник: source_type и snapshot.sourceType — letter', async () => {
    const { handler, createFromEvent, eventBus } = setup();
    await handler.handle(event({ recordKind: 'letter' }));
    expect(createFromEvent.mock.calls[0]![0][0]).toMatchObject({ source_type: 'letter' });
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      'notification.dispatch_requested',
      expect.objectContaining({ snapshot: expect.objectContaining({ sourceType: 'letter' }) }),
      expect.anything(),
    );
  });

  it('повтор доставки события не создаёт строк и не просит доставку (дедуп)', async () => {
    const { handler, eventBus } = setup({ created: [] });
    await handler.handle(event());
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('флаг уведомлений выключен — журнал не пишется', async () => {
    const { handler, createFromEvent } = setup({ enabled: false });
    await handler.handle(event());
    expect(createFromEvent).not.toHaveBeenCalled();
  });

  it('битый payload — warn без записи журнала', async () => {
    const { handler, createFromEvent, logger } = setup();
    await handler.handle(event({ recipientIds: [] }));
    expect(createFromEvent).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
  });

  it('нажавший — единственный получатель: журнал не пишется', async () => {
    const { handler, createFromEvent } = setup();
    await handler.handle(event({ recipientIds: [ACTOR] }));
    expect(createFromEvent).not.toHaveBeenCalled();
  });

  it('fail-closed: без портов видимости уведомления не отправляются', async () => {
    const { handler, createFromEvent } = setup({ failClosedNoPorts: true });
    await handler.handle(event());
    expect(createFromEvent).not.toHaveBeenCalled();
  });
});
