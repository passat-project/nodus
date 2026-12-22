import { describe, expect, it, vi } from 'vitest';

import { NotificationsService } from './notifications.service.js';
import {
  dispatchCreatedNotifications,
  resolveBatchMasked,
} from './events/dispatch-batch.helper.js';

/**
 * Проверка делегирования маскировки содержимого десктоп-попапов (ADR-0064, W15-12)
 * и предвычисления `masked` ДО транзакции `txRunner.run` (исключает чтение мимо `tx`).
 */
describe('NotificationsService.shouldMask и resolveBatchMasked (W15-12)', () => {
  it('делегирует проверку приватности в WebPushPrivacyService и fail-closed возвращает true без сервиса', async () => {
    const privacy = { shouldMask: vi.fn(async () => false) };
    const service = new NotificationsService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      undefined,
      privacy as never,
    );
    await expect(
      service.shouldMask({ source_type: 'letter', source_id: 'l-1', conversation_id: null }),
    ).resolves.toBe(false);
    expect(privacy.shouldMask).toHaveBeenCalledTimes(1);

    const noPrivacy = new NotificationsService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(
      noPrivacy.shouldMask({ source_type: 'letter', source_id: 'l-1', conversation_id: null }),
    ).resolves.toBe(true);
  });

  it('resolveBatchMasked предвычисляет флаг до tx и fail-closed возвращает true при ошибке', async () => {
    const shouldMask = vi.fn(async () => true);
    await expect(
      resolveBatchMasked(
        { shouldMask },
        { sourceType: 'conversation', sourceId: 'conv-1', conversationId: 'conv-1' },
      ),
    ).resolves.toBe(true);
    expect(shouldMask).toHaveBeenCalledTimes(1);

    const failing = vi.fn(async () => {
      throw new Error('db timeout');
    });
    await expect(
      resolveBatchMasked({ shouldMask: failing }, { sourceType: 'task', sourceId: 't-1' }),
    ).resolves.toBe(true);
  });

  it('dispatchCreatedNotifications пробрасывает предвычисленный masked без вызова shouldMask внутри tx', async () => {
    const shouldMask = vi.fn(async () => true);
    const service = {
      shouldDeliverBatch: vi.fn(async () => [true, true, true]),
      shouldMask,
    };
    const eventBus = { emit: vi.fn(async () => undefined) };
    const repo = { recordDeliveriesBatch: vi.fn(async () => undefined) };
    const rows = ['u1', 'u2', 'u3'].map((userId, idx) => ({
      id: `n-${idx + 1}`,
      user_id: userId,
      priority: 'high',
      kind: 'chat.mention',
      source_id: 'conv-1',
      conversation_id: 'conv-1',
      conversation_title: 'Секретный чат',
      message_id: 'm-1',
      thread_root_id: null,
      preview: 'Текст',
      seq: BigInt(idx + 1),
    }));

    const masked = await resolveBatchMasked(service, {
      sourceType: 'conversation',
      sourceId: 'conv-1',
      conversationId: 'conv-1',
    });
    await dispatchCreatedNotifications({
      tx: {} as never,
      created: rows,
      service: service as never,
      repo: repo as never,
      eventBus: eventBus as never,
      actorId: null,
      actorName: null,
      sourceType: 'conversation',
      masked,
      aggregateId: 'conv-1',
    });

    expect(shouldMask).toHaveBeenCalledTimes(1);
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      'notification.dispatch_batch',
      expect.objectContaining({
        shared: expect.objectContaining({ masked: true }),
      }),
      expect.anything(),
    );
  });
});
