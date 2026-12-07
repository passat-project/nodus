import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as webpush from 'web-push';

import type { NotificationRow } from './notifications.repository.js';
import { WebPushService } from './web-push.service.js';

const VAPID_KEYS = webpush.generateVAPIDKeys();

function makeRow(patch: Partial<NotificationRow> = {}): NotificationRow {
  return {
    id: '99999999-9999-9999-9999-999999999999',
    seq: BigInt(10),
    user_id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    priority: 'high',
    kind: 'chat.direct_message',
    source_type: 'message',
    source_id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
    source_seq: BigInt(5),
    actor_id: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
    preview: 'Проверь смету до обеда',
    urgent_text: null,
    conversation_id: 'dddddddd-dddd-dddd-dddd-dddddddddddd',
    conversation_title: null,
    message_id: 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee',
    thread_root_id: null,
    created_at: new Date('2026-12-07T12:00:00Z'),
    read_at: null,
    ack_at: null,
    repeats_stopped_at: null,
    ...patch,
  };
}

describe('WebPushService (#1283)', () => {
  const pushRepo = {
    upsert: vi.fn(),
    deleteByEndpoint: vi.fn(),
    deleteByIds: vi.fn(),
    listByUserId: vi.fn(),
  };
  const notificationsRepo = {
    recordDelivery: vi.fn(),
  };
  const notificationsService = {
    shouldDeliver: vi.fn(),
    summary: vi.fn(),
    actorName: vi.fn(),
  };
  const sender = vi.fn();

  const savedEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...savedEnv };
    notificationsService.shouldDeliver.mockResolvedValue(true);
    notificationsService.summary.mockResolvedValue({
      attention: 3,
      urgent: 1,
      high: 1,
      medium: 1,
      low: 0,
    });
    notificationsService.actorName.mockResolvedValue('Анна Соколова');
  });

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  function enablePushEnv() {
    process.env.WEB_PUSH_ENABLED = 'true';
    process.env.WEB_PUSH_VAPID_PUBLIC_KEY = VAPID_KEYS.publicKey;
    process.env.WEB_PUSH_VAPID_PRIVATE_KEY = VAPID_KEYS.privateKey;
    process.env.WEB_PUSH_VAPID_SUBJECT = 'mailto:admin@nodus.by';
    process.env.WEB_PUSH_PUBLIC_ORIGIN = 'https://nodus.by';
  }

  it('при WEB_PUSH_ENABLED=false полностью молчит (I11) и не делает внешних запросов', async () => {
    delete process.env.WEB_PUSH_ENABLED;
    const service = new WebPushService(
      pushRepo as never,
      notificationsRepo as never,
      notificationsService as never,
      sender,
    );

    expect(service.getPublicConfig()).toEqual({ enabled: false, publicKey: null });
    await service.sendForNotification(makeRow(), 0);
    expect(pushRepo.listByUserId).not.toHaveBeenCalled();
    expect(sender).not.toHaveBeenCalled();
  });

  it('отклоняет приватный/SSRF endpoint и сохраняет валидную подписку', async () => {
    enablePushEnv();
    const now = new Date('2026-12-07T12:00:00Z');
    pushRepo.upsert.mockResolvedValue({
      id: '11111111-1111-1111-1111-111111111111',
      userId: 'u1',
      endpoint: 'https://fcm.googleapis.com/fcm/send/token-1',
      p256dh: 'p256dh-key-1234567890',
      auth: 'auth-secret-1234',
      userAgent: 'Android · Chrome',
      createdAt: now,
      updatedAt: now,
    });

    const service = new WebPushService(
      pushRepo as never,
      notificationsRepo as never,
      notificationsService as never,
      sender,
    );

    expect(service.getPublicConfig()).toEqual({ enabled: true, publicKey: VAPID_KEYS.publicKey });

    await expect(
      service.upsertSubscription('u1', {
        endpoint: 'https://192.168.1.94/push',
        keys: { p256dh: 'p256dh-key-1234567890', auth: 'auth-secret-1234' },
      }),
    ).rejects.toThrow(/публичный HTTPS/);

    const saved = await service.upsertSubscription('u1', {
      endpoint: 'https://fcm.googleapis.com/fcm/send/token-1',
      keys: { p256dh: 'p256dh-key-1234567890', auth: 'auth-secret-1234' },
      userAgent: 'Android · Chrome',
    });
    expect(saved.userAgent).toBe('Android · Chrome');
    expect(pushRepo.upsert).toHaveBeenCalledTimes(1);
  });

  it('не шлёт фоновый low и уважает DND, а для high/urgent отправляет с Urgency: high и чистит 410', async () => {
    enablePushEnv();
    const service = new WebPushService(
      pushRepo as never,
      notificationsRepo as never,
      notificationsService as never,
      sender,
    );

    // 1. Фоновый low-приоритет не будит телефон.
    await service.sendForNotification(makeRow({ priority: 'low' }), 0);
    expect(sender).not.toHaveBeenCalled();

    // 2. DND-окно подавляет обычные уведомления.
    notificationsService.shouldDeliver.mockResolvedValueOnce(false);
    await service.sendForNotification(makeRow({ priority: 'high' }), 0);
    expect(sender).not.toHaveBeenCalled();

    // 3. Одно устройство живо, второе протухло (410 Gone) — живое доставлено, мёртвое удалено.
    pushRepo.listByUserId.mockResolvedValue([
      {
        id: 'sub-alive',
        userId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        endpoint: 'https://web.push.apple.com/live-1',
        p256dh: 'p256dh-key-1234567890',
        auth: 'auth-secret-1234',
        userAgent: 'iPhone',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        id: 'sub-gone',
        userId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        endpoint: 'https://fcm.googleapis.com/fcm/send/gone-2',
        p256dh: 'p256dh-key-1234567890',
        auth: 'auth-secret-1234',
        userAgent: 'Old Android',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    sender
      .mockResolvedValueOnce({ statusCode: 201 })
      .mockRejectedValueOnce(Object.assign(new Error('Gone'), { statusCode: 410 }));

    await service.sendForNotification(makeRow({ priority: 'high' }), 0);

    expect(sender).toHaveBeenCalledTimes(2);
    expect(sender.mock.calls[0]?.[2]).toMatchObject({ urgency: 'high' });
    expect(pushRepo.deleteByIds).toHaveBeenCalledWith(['sub-gone']);
    expect(notificationsRepo.recordDelivery).toHaveBeenCalledWith(
      '99999999-9999-9999-9999-999999999999',
      'push',
      0,
    );
  });
});
