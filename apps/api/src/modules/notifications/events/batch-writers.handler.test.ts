import { describe, expect, it, vi } from 'vitest';
import { NOTIFICATION_EVENTS } from '@nodus/contracts';

import { MailNotificationWriter } from './mail-events.handler.js';
import { TaskNotificationWriter } from './task-events.handler.js';

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const ACTOR = '33333333-3333-4333-8333-333333333333';
const SOURCE_ID = '44444444-4444-4444-8444-444444444444';
const EVENT_ID = '55555555-5555-4555-8555-555555555555';
const TX = 'tx-batch';

describe('MailNotificationWriter и TaskNotificationWriter: пакетный fan-out (#1278)', () => {
  it('MailNotificationWriter использует dispatch_batch, recordDeliveriesBatch и repeats при >1 получателе', async () => {
    const created = [
      {
        id: '66666666-6666-4666-8666-666666666601',
        seq: 1n,
        user_id: U1,
        priority: 'urgent',
        kind: 'letter.arrived',
        source_id: SOURCE_ID,
        source_seq: 0n,
        conversation_id: null,
        conversation_title: null,
        message_id: null,
        thread_root_id: null,
        preview: 'Тема',
      },
      {
        id: '66666666-6666-4666-8666-666666666602',
        seq: 2n,
        user_id: U2,
        priority: 'medium',
        kind: 'letter.arrived',
        source_id: SOURCE_ID,
        source_seq: 0n,
        conversation_id: null,
        conversation_title: null,
        message_id: null,
        thread_root_id: null,
        preview: 'Тема',
      },
    ];
    const repo = {
      createFromEvent: vi.fn(async () => created),
      recordDeliveriesBatch: vi.fn(async () => undefined),
    };
    const txRunner = { run: vi.fn((cb: (tx: string) => unknown) => cb(TX)) };
    const eventBus = { emit: vi.fn() };
    const featureFlags = { isEnabled: vi.fn(async () => true) };
    const membership = { holdersOf: vi.fn(async () => [{ id: U1 }, { id: U2 }]) };
    const notifications = {
      shouldDeliver: vi.fn(async () => true),
      shouldDeliverBatch: vi.fn(async () => [true, false]),
    };
    const repeats = { enqueue: vi.fn(async () => undefined) };

    const writer = new MailNotificationWriter(
      repo as never,
      txRunner as never,
      eventBus as never,
      featureFlags as never,
      membership as never,
      notifications as never,
      repeats as never,
    );

    await writer.write(
      {
        id: EVENT_ID,
        type: 'correspondence.letter_received',
        actorId: ACTOR,
        payload: {},
        createdAt: '2026-12-06T00:00:00Z',
      } as never,
      { kind: 'letter.arrived', preview: 'Тема', sourceType: 'letter', sourceId: SOURCE_ID },
    );

    expect(repo.recordDeliveriesBatch).toHaveBeenCalledTimes(1);
    expect(eventBus.emit).toHaveBeenCalledWith(
      TX,
      NOTIFICATION_EVENTS.DISPATCH_BATCH,
      expect.objectContaining({
        shared: expect.objectContaining({
          sourceId: SOURCE_ID,
          sourceType: 'letter',
          preview: 'Тема',
        }),
        recipients: [
          expect.objectContaining({
            notificationId: created[0]!.id,
            userId: U1,
            priority: 'urgent',
            seq: 1,
          }),
          expect.objectContaining({
            notificationId: created[1]!.id,
            userId: U2,
            silent: true,
            seq: 2,
          }),
        ],
      }),
      expect.objectContaining({ aggregateType: 'notification', aggregateId: SOURCE_ID }),
    );
    // #771: у письма нет seq сообщения — messageSeq не подставляем (0 глушил бы тосты).
    const batchPayload = eventBus.emit.mock.calls[0]![2] as { shared: Record<string, unknown> };
    expect(batchPayload.shared).not.toHaveProperty('messageSeq');
    expect(repeats.enqueue).toHaveBeenCalledWith(created[0]!.id);
  });

  it('TaskNotificationWriter использует dispatch_batch и ставит urgent-повторы после коммита tx', async () => {
    const created = [
      {
        id: '77777777-7777-4777-8777-777777777701',
        seq: 10n,
        user_id: U1,
        priority: 'high',
        kind: 'task.assigned',
        source_id: SOURCE_ID,
        conversation_id: null,
        conversation_title: null,
        message_id: null,
        thread_root_id: null,
        preview: 'Задача #1',
      },
      {
        id: '77777777-7777-4777-8777-777777777702',
        seq: 11n,
        user_id: U2,
        priority: 'urgent',
        kind: 'task.assigned',
        source_id: SOURCE_ID,
        conversation_id: null,
        conversation_title: null,
        message_id: null,
        thread_root_id: null,
        preview: 'Задача #1',
      },
    ];
    const repo = {
      createFromEvent: vi.fn(async () => created),
      recordDeliveriesBatch: vi.fn(async () => undefined),
    };
    const txRunner = { run: vi.fn((cb: (tx: string) => unknown) => cb(TX)) };
    const eventBus = { emit: vi.fn() };
    const featureFlags = { isEnabled: vi.fn(async () => true) };
    const notifications = {
      shouldDeliver: vi.fn(async () => true),
      shouldDeliverBatch: vi.fn(async () => [true, true]),
    };
    const repeats = { enqueue: vi.fn(async () => undefined) };

    const writer = new TaskNotificationWriter(
      repo as never,
      txRunner as never,
      eventBus as never,
      featureFlags as never,
      notifications as never,
      repeats as never,
    );

    await writer.write({
      id: EVENT_ID,
      type: 'task.assigned',
      actorId: ACTOR,
      payload: { taskId: SOURCE_ID, number: 1, title: 'Монтаж', assigneeId: U1 },
      createdAt: '2026-12-06T00:00:00Z',
    } as never);

    expect(repo.recordDeliveriesBatch).toHaveBeenCalledTimes(1);
    expect(eventBus.emit).toHaveBeenCalledWith(
      TX,
      NOTIFICATION_EVENTS.DISPATCH_BATCH,
      expect.objectContaining({
        shared: expect.objectContaining({ sourceId: SOURCE_ID, preview: 'Задача #1' }),
        recipients: expect.any(Array),
      }),
      expect.objectContaining({ aggregateType: 'notification', aggregateId: SOURCE_ID }),
    );
    expect(repeats.enqueue).toHaveBeenCalledWith(created[1]!.id);
  });
});
