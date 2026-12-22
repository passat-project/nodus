import type { AuthUser, PushSubscriptionSummary } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { WebPushController } from './web-push.controller.js';
import type { WebPushService } from './web-push.service.js';

const USER: AuthUser = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'ivanov@nodus.local',
  displayName: 'Иванов Иван',
  permissions: [],
};

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/token-1';

const SUMMARY: PushSubscriptionSummary = {
  id: '22222222-2222-4222-8222-222222222222',
  userAgent: 'Android',
  createdAt: '2026-12-07T12:00:00.000Z',
  updatedAt: '2026-12-07T12:00:00.000Z',
};

describe('WebPushController', () => {
  it('отдаёт публичную конфигурацию VAPID из сервиса', () => {
    const service = {
      getPublicConfig: vi.fn().mockReturnValue({ enabled: true, publicKey: 'BPubKey' }),
    } as unknown as WebPushService;
    const controller = new WebPushController(service);

    expect(controller.vapidKey()).toEqual({ enabled: true, publicKey: 'BPubKey' });
  });

  it('возвращает список подписок строго текущего пользователя', async () => {
    const service = {
      listSubscriptions: vi.fn().mockResolvedValue([SUMMARY]),
    } as unknown as WebPushService;
    const controller = new WebPushController(service);

    const res = await controller.list(USER);
    expect(service.listSubscriptions).toHaveBeenCalledWith(USER.id);
    expect(res).toEqual({ items: [SUMMARY] });
  });

  it('сохраняет, удаляет по endpoint и удалённо отзывает подписку по id в скоупе текущего пользователя', async () => {
    const service = {
      upsertSubscription: vi.fn().mockResolvedValue(SUMMARY),
      deleteSubscription: vi.fn().mockResolvedValue({ deleted: 1 }),
      deleteSubscriptionById: vi.fn().mockResolvedValue({ deleted: 1 }),
    } as unknown as WebPushService;
    const controller = new WebPushController(service);

    const body = {
      endpoint: ENDPOINT,
      keys: { p256dh: 'p256dh-key-1234567890', auth: 'auth-key-1234' },
      userAgent: 'Android',
    };
    const sessionId = '33333333-3333-4333-8333-333333333333';
    expect(await controller.upsert(USER, sessionId, body)).toEqual(SUMMARY);
    expect(service.upsertSubscription).toHaveBeenCalledWith(USER.id, body, sessionId);

    expect(await controller.remove(USER, { endpoint: ENDPOINT })).toEqual({ deleted: 1 });
    expect(service.deleteSubscription).toHaveBeenCalledWith(USER.id, ENDPOINT);

    expect(await controller.removeById(USER, SUMMARY.id)).toEqual({ deleted: 1 });
    expect(service.deleteSubscriptionById).toHaveBeenCalledWith(USER.id, SUMMARY.id);
  });
});
