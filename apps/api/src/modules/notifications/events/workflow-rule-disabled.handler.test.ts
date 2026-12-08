import { RULE_LIMITS, WORKFLOW_EVENTS, type DomainEvent } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { WorkflowRuleDisabledHandler } from './workflow-rule-disabled.handler.js';

const WORKFLOW = '00000000-0000-4000-8000-000000000201';
const RULE = '00000000-0000-4000-8000-000000000205';
const OWNER = '00000000-0000-4000-8000-000000000202';
const EVENT = '00000000-0000-4000-8000-000000000203';

function event(payload: Record<string, unknown> = {}): DomainEvent<Record<string, unknown>> {
  return {
    id: EVENT,
    type: WORKFLOW_EVENTS.RULE_DISABLED,
    actorId: null,
    payload: {
      workflowId: WORKFLOW,
      ruleId: RULE,
      ruleName: 'Контроль комплекта',
      ownerId: OWNER,
      ...payload,
    },
    createdAt: new Date().toISOString(),
  };
}

/** Строка журнала, которую вернул бы INSERT … RETURNING. */
function row() {
  return {
    id: '00000000-0000-4000-8000-000000000204',
    seq: 7n,
    user_id: OWNER,
    priority: 'high',
    kind: 'rule_disabled',
    source_type: 'workflow',
    source_id: WORKFLOW,
    source_seq: 0n,
    rule_id: RULE,
    actor_id: null,
    preview: `Правило «Контроль комплекта» отключено после ${RULE_LIMITS.failuresToDisable} сбоев подряд`,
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

function setup(options: { ownerId?: string | null; enabled?: boolean } = {}) {
  const created = options.ownerId === null ? [] : [row()];
  const createFromEvent = vi.fn<
    (rows: Array<Record<string, unknown>>, tx?: unknown) => Promise<unknown[]>
  >(async () => created);
  const eventBus = { emit: vi.fn(async () => void 0) };
  const handler = new WorkflowRuleDisabledHandler(
    { createFromEvent } as never,
    { run: (fn: (tx: unknown) => unknown) => fn({}) } as never,
    eventBus as never,
    { isEnabled: vi.fn(async () => options.enabled ?? true) } as never,
    { setContext: vi.fn(), warn: vi.fn() } as never,
  );
  return { handler, createFromEvent, eventBus };
}

describe('автоотключение правила (#448): уведомление владельцу с id правила (#1110)', () => {
  it('пишет rule_id и source_id маршрута, просит доставку', async () => {
    const { handler, createFromEvent, eventBus } = setup();
    await handler.handle(event());

    const rows = createFromEvent.mock.calls[0]![0];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      user_id: OWNER,
      kind: 'rule_disabled',
      priority: 'high',
      source_type: 'workflow',
      source_id: WORKFLOW,
      rule_id: RULE,
      actor_id: null,
    });
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      'notification.dispatch_requested',
      expect.objectContaining({
        snapshot: expect.objectContaining({
          notificationId: row().id,
          sourceType: 'workflow',
          sourceId: WORKFLOW,
          kind: 'rule_disabled',
        }),
      }),
      expect.anything(),
    );
  });

  it('владельца нет — уведомление не пишется', async () => {
    const { handler, createFromEvent, eventBus } = setup({ ownerId: null });
    await handler.handle(event({ ownerId: null }));
    expect(createFromEvent).not.toHaveBeenCalled();
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('модуль уведомлений выключен флагом — тишина', async () => {
    const { handler, createFromEvent } = setup({ enabled: false });
    await handler.handle(event());
    expect(createFromEvent).not.toHaveBeenCalled();
  });
});
