import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DispatchHandler } from './dispatch.handler.js';

/** Повторы важного (#177, ревизия модели 05.10): BullMQ-повторы ставятся
 *  КАЖДОМУ urgent-уведомлению при первой доставке (5 мин × 12 до часа);
 *  гасит прочтение/ответ/реакция или потолок (стоп-повторы в репозитории). */

const TX = 'tx-dispatch';

function makeEvent(
  snapshot: Record<string, unknown>,
  attempt = 0,
): Parameters<DispatchHandler['handle']>[0] {
  return {
    id: '77777777-7777-7777-7777-777777777777',
    type: 'notification.dispatch_requested',
    actorId: '88888888-8888-8888-8888-888888888888',
    payload: {
      snapshot: {
        notificationId: '99999999-9999-9999-9999-999999999999',
        userId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        priority: 'urgent',
        kind: 'urgent.message',
        sourceId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
        conversationId: null,
        conversationTitle: null,
        messageId: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
        threadRootId: null,
        preview: 'Текст',
        ...snapshot,
      },
      attempt,
      seq: 1,
    },
    createdAt: '2026-10-05T00:00:00Z',
  } as never;
}

describe('DispatchHandler: повторы важного (#177)', () => {
  const repo = { recordDelivery: vi.fn(), findById: vi.fn() };
  const repeats = { enqueue: vi.fn() };
  const txRunner = { run: vi.fn((cb: (tx: string) => unknown) => cb(TX)) };
  const featureFlags = { isEnabled: vi.fn() };
  let handler: DispatchHandler;

  beforeEach(() => {
    vi.clearAllMocks();
    featureFlags.isEnabled.mockResolvedValue(true);
    repo.findById.mockResolvedValue({ id: '99999999-9999-9999-9999-999999999999' });
    handler = new DispatchHandler(
      repo as never,
      txRunner as never,
      repeats as never,
      featureFlags as never,
    );
  });

  it('urgent при первой доставке — повторы ставятся', async () => {
    await handler.handle(makeEvent({}));
    expect(repeats.enqueue).toHaveBeenCalledTimes(1);
  });

  it('повтор-попытка (attempt>0) — повторно не ставится', async () => {
    await handler.handle(makeEvent({}, 2));
    expect(repeats.enqueue).not.toHaveBeenCalled();
  });

  it('не-urgent — повторов нет', async () => {
    await handler.handle(makeEvent({ priority: 'high' }));
    expect(repeats.enqueue).not.toHaveBeenCalled();
  });

  it('#267: строка вычищена (удалённое сообщение) — тихий пропуск без доставки', async () => {
    repo.findById.mockResolvedValue(null);
    await handler.handle(makeEvent({}));
    expect(repo.recordDelivery).not.toHaveBeenCalled();
    expect(repeats.enqueue).not.toHaveBeenCalled();
  });

  it('#771: прочитано до диспетчера — без доставки, повторов и Web Push', async () => {
    const webPushQueue = { enqueue: vi.fn().mockResolvedValue(undefined) };
    const withPush = new DispatchHandler(
      repo as never,
      txRunner as never,
      repeats as never,
      featureFlags as never,
      webPushQueue as never,
    );
    repo.findById.mockResolvedValue({
      id: '99999999-9999-9999-9999-999999999999',
      priority: 'urgent',
      read_at: new Date('2026-12-01T10:00:00Z'),
      repeats_stopped_at: null,
    });
    await withPush.handle(makeEvent({}));
    expect(repo.recordDelivery).not.toHaveBeenCalled();
    expect(repeats.enqueue).not.toHaveBeenCalled();
    expect(webPushQueue.enqueue).not.toHaveBeenCalled();
  });

  it('#771: повторы остановлены до доставки — доставляем, но не повторяем', async () => {
    repo.findById.mockResolvedValue({
      id: '99999999-9999-9999-9999-999999999999',
      read_at: null,
      repeats_stopped_at: new Date('2026-12-01T09:00:00Z'),
    });
    await handler.handle(makeEvent({}));
    expect(repo.recordDelivery).toHaveBeenCalledTimes(1);
    expect(repeats.enqueue).not.toHaveBeenCalled();
  });

  it('#1283: ставит Web Push в фоновую BullMQ-очередь для не-low приоритетов и пропускает low', async () => {
    const webPushQueue = { enqueue: vi.fn().mockResolvedValue(undefined) };
    const withPush = new DispatchHandler(
      repo as never,
      txRunner as never,
      repeats as never,
      featureFlags as never,
      webPushQueue as never,
    );

    repo.findById.mockResolvedValueOnce({
      id: '99999999-9999-9999-9999-999999999999',
      priority: 'high',
      kind: 'chat.direct_message',
      conversation_id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
      read_at: null,
      repeats_stopped_at: null,
    });
    await withPush.handle(makeEvent({ priority: 'high', kind: 'chat.direct_message' }, 0));
    expect(webPushQueue.enqueue).toHaveBeenCalledWith(
      {
        notificationId: '99999999-9999-9999-9999-999999999999',
        userId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        priority: 'high',
        isChat: true,
      },
      0,
    );

    webPushQueue.enqueue.mockClear();
    repo.findById.mockResolvedValueOnce({
      id: '99999999-9999-9999-9999-999999999999',
      priority: 'low',
      read_at: null,
      repeats_stopped_at: null,
    });
    await withPush.handle(makeEvent({ priority: 'low' }, 0));
    expect(webPushQueue.enqueue).not.toHaveBeenCalled();

    // Осознанная правка (`chat.message_edited`, priority=medium) на телефон НЕ уходит (#1624).
    webPushQueue.enqueue.mockClear();
    repo.findById.mockResolvedValueOnce({
      id: '99999999-9999-9999-9999-999999999999',
      priority: 'medium',
      kind: 'chat.message_edited',
      read_at: null,
      repeats_stopped_at: null,
    });
    await withPush.handle(makeEvent({ priority: 'medium', kind: 'chat.message_edited' }, 0));
    expect(webPushQueue.enqueue).not.toHaveBeenCalled();

    // Предупреждение «скоро срок» (`task.deadline_soon`, priority=medium) на телефон НЕ уходит (#1676).
    repo.findById.mockResolvedValueOnce({
      id: '99999999-9999-9999-9999-999999999999',
      priority: 'medium',
      kind: 'task.deadline_soon',
      read_at: null,
      repeats_stopped_at: null,
    });
    await withPush.handle(makeEvent({ priority: 'medium', kind: 'task.deadline_soon' }, 0));
    expect(webPushQueue.enqueue).not.toHaveBeenCalled();
  });

  it('#1439: не ставит задачу в WebPushQueue без активной подписки или при выключенном Web Push', async () => {
    const webPushQueue = {
      isConfigured: vi.fn().mockReturnValue(true),
      enqueue: vi.fn().mockResolvedValue(undefined),
    };
    const pushRepo = { findSubscribedUserIds: vi.fn() };
    const withPrefilter = new DispatchHandler(
      repo as never,
      txRunner as never,
      repeats as never,
      featureFlags as never,
      webPushQueue as never,
      pushRepo as never,
    );

    // Нет подписки → пропуск
    pushRepo.findSubscribedUserIds.mockResolvedValueOnce(new Set());
    repo.findById.mockResolvedValueOnce({
      id: '99999999-9999-9999-9999-999999999999',
      priority: 'high',
      read_at: null,
      repeats_stopped_at: null,
    });
    await withPrefilter.handle(makeEvent({ priority: 'high' }, 0));
    expect(pushRepo.findSubscribedUserIds).toHaveBeenCalledWith([
      'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    ]);
    expect(webPushQueue.enqueue).not.toHaveBeenCalled();

    // Есть подписка → ставим
    pushRepo.findSubscribedUserIds.mockResolvedValueOnce(
      new Set(['aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa']),
    );
    repo.findById.mockResolvedValueOnce({
      id: '99999999-9999-9999-9999-999999999999',
      priority: 'high',
      read_at: null,
      repeats_stopped_at: null,
    });
    await withPrefilter.handle(makeEvent({ priority: 'high' }, 0));
    expect(webPushQueue.enqueue).toHaveBeenCalledWith(
      {
        notificationId: '99999999-9999-9999-9999-999999999999',
        userId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        priority: 'high',
        isChat: false,
      },
      0,
    );

    // Web Push выключен → даже не ходим в pushRepo
    webPushQueue.enqueue.mockClear();
    pushRepo.findSubscribedUserIds.mockClear();
    webPushQueue.isConfigured.mockReturnValueOnce(false);
    repo.findById.mockResolvedValueOnce({
      id: '99999999-9999-9999-9999-999999999999',
      priority: 'high',
      read_at: null,
      repeats_stopped_at: null,
    });
    await withPrefilter.handle(makeEvent({ priority: 'high' }, 0));
    expect(pushRepo.findSubscribedUserIds).not.toHaveBeenCalled();
    expect(webPushQueue.enqueue).not.toHaveBeenCalled();
  });
});
