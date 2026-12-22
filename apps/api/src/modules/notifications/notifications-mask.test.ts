import { describe, expect, it, vi } from 'vitest';

import { NotificationsService } from './notifications.service.js';

/**
 * Проверка делегирования маскировки содержимого десктоп-попапов (ADR-0064, W15-12):
 * при наличии `WebPushPrivacyService` решение берётся у него, без него — `false`.
 */
describe('NotificationsService.shouldMask (W15-12)', () => {
  it('делегирует проверку приватности в WebPushPrivacyService и возвращает false без сервиса', async () => {
    const privacy = { shouldMask: vi.fn(async () => true) };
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
    ).resolves.toBe(true);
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
    ).resolves.toBe(false);
  });
});
