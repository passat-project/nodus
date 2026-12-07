import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NOTIFICATION_EVENTS } from '@nodus/contracts';

import { MessageSentHandler } from './message-sent.handler.js';
import type { NotificationInsert } from '../notifications.repository.js';

const CONV = '11111111-1111-1111-1111-111111111111';
const AUTHOR = '22222222-2222-2222-2222-222222222222';
const ALICE = '33333333-3333-3333-3333-333333333333';
const MSG = '44444444-4444-4444-4444-444444444444';
const EVENT_ID = '55555555-5555-5555-5555-555555555555';
const NOTIF_ID = '66666666-6666-6666-6666-666666666666';
const TX = 'tx-handle';

function makeEvent(payload: Record<string, unknown> = {}) {
  return {
    id: EVENT_ID,
    type: 'chat.message_sent',
    actorId: AUTHOR,
    payload: {
      conversationId: CONV,
      messageId: MSG,
      seq: 5,
      authorId: AUTHOR,
      threadRootId: null,
      urgent: false,
      mentionedUserIds: [],
      message: { text: 'Привет' },
      ...payload,
    },
    createdAt: '2026-10-01T00:00:00Z',
  } as never;
}

const state = {
  type: 'group' as const,
  title: 'Проект',
  members: [
    { userId: AUTHOR, muted: false },
    { userId: ALICE, muted: false },
  ],
};

describe('MessageSentHandler', () => {
  const repo = {
    createFromEvent: vi.fn(),
    stopRepeats: vi.fn(),
  };
  const service = {
    conversationState: vi.fn(),
    threadWatcherIds: vi.fn(),
    buildInsertsFromMessageEvent: vi.fn(),
    shouldDeliver: vi.fn().mockResolvedValue(true),
  };
  const txRunner = { run: vi.fn((cb: (tx: string) => unknown) => cb(TX)) };
  const eventBus = { emit: vi.fn() };
  const featureFlags = { isEnabled: vi.fn() };
  let handler: MessageSentHandler;

  beforeEach(() => {
    vi.clearAllMocks();
    featureFlags.isEnabled.mockResolvedValue(true);
    service.conversationState.mockResolvedValue(state);
    service.threadWatcherIds.mockResolvedValue([]);
    const insert: NotificationInsert = {
      id: NOTIF_ID,
      user_id: ALICE,
      priority: 'high',
      kind: 'chat.mention',
      source_type: 'conversation',
      source_id: CONV,
      source_seq: 5n,
      actor_id: AUTHOR,
      preview: 'Привет',
      urgent_text: null,
      conversation_id: CONV,
      conversation_title: 'Проект',
      message_id: MSG,
      thread_root_id: null,
      event_id: EVENT_ID,
    };
    service.buildInsertsFromMessageEvent.mockReturnValue([insert]);
    repo.createFromEvent.mockResolvedValue([
      {
        ...insert,
        seq: 1n,
        created_at: new Date(),
        read_at: null,
        ack_at: null,
        repeats_stopped_at: null,
      },
    ]);
    handler = new MessageSentHandler(
      service as never,
      repo as never,
      txRunner as never,
      eventBus as never,
      featureFlags as never,
      { setContext: vi.fn(), debug: vi.fn() } as never,
    );
  });

  it('создаёт журнал и эмитит dispatch на каждую созданную строку', async () => {
    await handler.handle(makeEvent());
    expect(repo.createFromEvent).toHaveBeenCalledTimes(1);
    expect(eventBus.emit).toHaveBeenCalledWith(
      TX,
      NOTIFICATION_EVENTS.DISPATCH_REQUESTED,
      expect.objectContaining({ attempt: 0, snapshot: expect.objectContaining({ userId: ALICE }) }),
      expect.objectContaining({ aggregateType: 'notification' }),
    );
  });

  it('D4: повторная доставка события (0 созданных) — эмитов нет', async () => {
    repo.createFromEvent.mockResolvedValue([]);
    await handler.handle(makeEvent());
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('#1142: DND получателя — строка журнала есть, dispatch тихий (silent)', async () => {
    service.shouldDeliver.mockResolvedValue(false);
    await handler.handle(makeEvent());
    expect(repo.createFromEvent).toHaveBeenCalledTimes(1);
    expect(eventBus.emit).toHaveBeenCalledWith(
      TX,
      NOTIFICATION_EVENTS.DISPATCH_REQUESTED,
      expect.objectContaining({
        snapshot: expect.objectContaining({ userId: ALICE, silent: true }),
      }),
      expect.objectContaining({ aggregateType: 'notification' }),
    );
  });

  it('G4: флаг notifications выключен — тишина (чат жив)', async () => {
    featureFlags.isEnabled.mockResolvedValue(false);
    await handler.handle(makeEvent());
    expect(repo.createFromEvent).not.toHaveBeenCalled();
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('C3: ответ автора останавливает его срочные повторы в беседе', async () => {
    await handler.handle(makeEvent());
    expect(repo.stopRepeats).toHaveBeenCalledWith(AUTHOR, { conversationId: CONV });
  });

  it('беседа исчезла — тихий выход без ошибки', async () => {
    service.conversationState.mockResolvedValue(null);
    await expect(handler.handle(makeEvent())).resolves.toBeUndefined();
    expect(repo.createFromEvent).not.toHaveBeenCalled();
  });

  it('A8: правка не проходит сюда — упоминания фиксируются отправкой (снапшот payload)', async () => {
    await handler.handle(makeEvent({ mentionedUserIds: [ALICE] }));
    const arg = service.buildInsertsFromMessageEvent.mock.calls[0]![0] as {
      payload: { mentionedUserIds: string[] };
    };
    expect(arg.payload.mentionedUserIds).toEqual([ALICE]);
  });

  it('#1278: групповой чат (250 получателей) → 2 пакета dispatch_batch, 1 shouldDeliverBatch, 1 recordDeliveriesBatch и urgent-повторы после tx', async () => {
    const repeats = { enqueue: vi.fn().mockResolvedValue(undefined) };
    const batchRepo = {
      ...repo,
      recordDeliveriesBatch: vi.fn().mockResolvedValue(undefined),
    };
    const batchService = {
      ...service,
      shouldDeliverBatch: vi
        .fn()
        .mockImplementation(async (items: Array<{ userId: string }>) =>
          items.map((_, idx) => idx % 2 === 0),
        ),
    };
    const created = Array.from({ length: 250 }, (_, idx) => ({
      id: `00000000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}`,
      seq: BigInt(idx + 1),
      user_id: `10000000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}`,
      priority: idx === 0 ? 'urgent' : 'low',
      kind: idx === 0 ? 'urgent.message' : 'chat.group_message',
      source_type: 'conversation',
      source_id: CONV,
      source_seq: 5n,
      actor_id: AUTHOR,
      preview: 'Групповое сообщение',
      urgent_text: null,
      conversation_id: CONV,
      conversation_title: 'Общий',
      message_id: MSG,
      thread_root_id: null,
      event_id: EVENT_ID,
      created_at: new Date(),
      read_at: null,
      ack_at: null,
      repeats_stopped_at: null,
    }));
    batchService.buildInsertsFromMessageEvent.mockReturnValue(created);
    batchRepo.createFromEvent.mockResolvedValue(created);

    const batchHandler = new MessageSentHandler(
      batchService as never,
      batchRepo as never,
      txRunner as never,
      eventBus as never,
      featureFlags as never,
      { setContext: vi.fn(), debug: vi.fn() } as never,
      repeats as never,
    );

    await batchHandler.handle(makeEvent({ urgent: true }));

    expect(batchService.shouldDeliverBatch).toHaveBeenCalledTimes(1);
    expect(batchRepo.recordDeliveriesBatch).toHaveBeenCalledTimes(1);
    expect(batchRepo.recordDeliveriesBatch.mock.calls[0]![0]).toHaveLength(250);
    // 250 получателей упакованы в 2 компактных события `notification.dispatch_batch` (200 + 50, #1281).
    expect(eventBus.emit).toHaveBeenCalledTimes(2);
    expect(eventBus.emit.mock.calls[0]![1]).toBe(NOTIFICATION_EVENTS.DISPATCH_BATCH);
    const firstBatch = eventBus.emit.mock.calls[0]![2] as {
      shared: { conversationId: string; preview: string };
      recipients: Array<{ userId: string; silent?: boolean }>;
    };
    expect(firstBatch.shared.conversationId).toBe(CONV);
    expect(firstBatch.shared.preview).toBe('Групповое сообщение');
    expect(firstBatch.recipients).toHaveLength(200);
    // silent опускается при false для экономии байтов в Redis Stream (#1281).
    expect(firstBatch.recipients[0]).not.toHaveProperty('silent');
    expect(firstBatch.recipients[1]!.silent).toBe(true);
    expect(eventBus.emit.mock.calls[1]![1]).toBe(NOTIFICATION_EVENTS.DISPATCH_BATCH);
    expect((eventBus.emit.mock.calls[1]![2] as { recipients: unknown[] }).recipients).toHaveLength(
      50,
    );
    // Urgent-повтор поставлен строго для urgent-строки после завершения tx.
    expect(repeats.enqueue).toHaveBeenCalledTimes(1);
    expect(repeats.enqueue).toHaveBeenCalledWith(created[0]!.id);
  });

  it('при разнородных preview в одной пачке безопасно откатывается на полный формат items (#1281)', async () => {
    const batchRepo = {
      ...repo,
      createFromEvent: vi.fn(),
      recordDeliveriesBatch: vi.fn(async () => undefined),
    };
    const batchService = {
      ...service,
      buildInsertsFromMessageEvent: vi.fn(),
      shouldDeliver: vi.fn(async () => true),
      shouldDeliverBatch: vi.fn(async () => [true, false]),
    };
    const created = [
      {
        id: '00000000-0000-4000-8000-000000000001',
        seq: 1n,
        user_id: '10000000-0000-4000-8000-000000000001',
        priority: 'low',
        kind: 'chat.group_message',
        source_type: 'conversation',
        source_id: CONV,
        source_seq: 5n,
        actor_id: AUTHOR,
        preview: 'Текст A',
        urgent_text: null,
        conversation_id: CONV,
        conversation_title: 'Общий',
        message_id: MSG,
        thread_root_id: null,
        event_id: EVENT_ID,
        created_at: new Date(),
        read_at: null,
        ack_at: null,
        repeats_stopped_at: null,
      },
      {
        id: '00000000-0000-4000-8000-000000000002',
        seq: 2n,
        user_id: '10000000-0000-4000-8000-000000000002',
        priority: 'high',
        kind: 'chat.mention',
        source_type: 'conversation',
        source_id: CONV,
        source_seq: 5n,
        actor_id: AUTHOR,
        preview: 'Текст B',
        urgent_text: null,
        conversation_id: CONV,
        conversation_title: 'Общий',
        message_id: MSG,
        thread_root_id: null,
        event_id: EVENT_ID,
        created_at: new Date(),
        read_at: null,
        ack_at: null,
        repeats_stopped_at: null,
      },
    ];
    batchService.buildInsertsFromMessageEvent.mockReturnValue(created);
    batchRepo.createFromEvent.mockResolvedValue(created);
    const handler = new MessageSentHandler(
      batchService as never,
      batchRepo as never,
      txRunner as never,
      eventBus as never,
      featureFlags as never,
      { setContext: vi.fn(), debug: vi.fn() } as never,
    );
    await handler.handle(makeEvent({}));
    expect(eventBus.emit).toHaveBeenCalledWith(
      TX,
      NOTIFICATION_EVENTS.DISPATCH_BATCH,
      expect.objectContaining({ items: expect.any(Array) }),
      expect.any(Object),
    );
  });
});
