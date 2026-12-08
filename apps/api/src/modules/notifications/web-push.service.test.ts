import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as webpush from 'web-push';
import { ui } from '@nodus/contracts';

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
    rule_id: null,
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

describe('WebPushService (#1283, ADR-0064)', () => {
  const pushRepo = {
    upsert: vi.fn(),
    deleteByEndpoint: vi.fn(),
    deleteById: vi.fn(),
    deleteAllByUserId: vi.fn(),
    deleteByIds: vi.fn(),
    listByUserId: vi.fn(),
  };
  const notificationsRepo = {
    recordDelivery: vi.fn(),
  };
  const notificationsService = {
    shouldDeliver: vi.fn(),
    summary: vi.fn(),
    actorRef: vi.fn(),
  };
  const privacy = {
    shouldMask: vi.fn(),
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
    notificationsService.actorRef.mockResolvedValue({
      id: 'actor-1',
      displayName: 'Анна Соколова',
      avatarUrl: '/api/v1/files/avatar-1/content?sig=test',
    });
    privacy.shouldMask.mockResolvedValue(false);
  });

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  function enablePushEnv(flag = 'true') {
    process.env.WEB_PUSH_ENABLED = flag;
    process.env.WEB_PUSH_VAPID_PUBLIC_KEY = VAPID_KEYS.publicKey;
    process.env.WEB_PUSH_VAPID_PRIVATE_KEY = VAPID_KEYS.privateKey;
    process.env.WEB_PUSH_VAPID_SUBJECT = 'mailto:admin@nodus.by';
    process.env.WEB_PUSH_PUBLIC_ORIGIN = 'https://nodus.by';
  }

  function makeService() {
    return new WebPushService(
      pushRepo as never,
      notificationsRepo as never,
      notificationsService as never,
      privacy as never,
      sender,
    );
  }

  it('при WEB_PUSH_ENABLED=false полностью молчит (I11) и не делает внешних запросов', async () => {
    delete process.env.WEB_PUSH_ENABLED;
    const service = makeService();

    expect(service.isConfigured()).toBe(false);
    expect(service.getPublicConfig()).toEqual({ enabled: false, publicKey: null });
    await service.sendForNotification(makeRow(), 0);
    expect(pushRepo.listByUserId).not.toHaveBeenCalled();
    expect(sender).not.toHaveBeenCalled();
  });

  it('отклоняет приватный/произвольный endpoint, поддерживает WEB_PUSH_ENABLED=yes и сохраняет валидную подписку', async () => {
    enablePushEnv('yes');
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

    const service = makeService();
    expect(service.isConfigured()).toBe(true);
    expect(service.getPublicConfig()).toEqual({ enabled: true, publicKey: VAPID_KEYS.publicKey });

    await expect(
      service.upsertSubscription('u1', {
        endpoint: 'https://192.168.1.94/push',
        keys: { p256dh: 'p256dh-key-1234567890', auth: 'auth-secret-1234' },
      }),
    ).rejects.toThrow(/официальные HTTPS-провайдеры/);

    const saved = await service.upsertSubscription('u1', {
      endpoint: 'https://fcm.googleapis.com/fcm/send/token-1',
      keys: { p256dh: 'p256dh-key-1234567890', auth: 'auth-secret-1234' },
      userAgent: 'Android · Chrome',
    });
    expect(saved.userAgent).toBe('Android · Chrome');
    expect(pushRepo.upsert).toHaveBeenCalledTimes(1);
  });

  it('поддерживает удалённый отзыв устройства по id (404 на чужой) и массовый отзыв', async () => {
    enablePushEnv();
    const service = makeService();

    pushRepo.deleteById.mockResolvedValueOnce(1);
    expect(await service.deleteSubscriptionById('u1', 'sub-1')).toEqual({ deleted: 1 });

    pushRepo.deleteById.mockResolvedValueOnce(0);
    await expect(service.deleteSubscriptionById('u1', 'foreign-sub')).rejects.toThrow(/не найдена/);

    pushRepo.deleteAllByUserId.mockResolvedValueOnce(4);
    expect(await service.revokeAllForUser('u1')).toBe(4);
  });

  it('иконка пуша — аватар актора, при отсутствии/маске — логотип (#1325)', async () => {
    enablePushEnv();
    const service = makeService();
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
    ]);
    sender.mockResolvedValue({ statusCode: 201 });

    await service.sendForNotification(makeRow({ priority: 'high' }), 0);
    const withAvatar = JSON.parse(String(sender.mock.calls[0]?.[1])) as {
      notification: { icon: string };
    };
    expect(withAvatar.notification.icon).toContain('/api/v1/files/avatar-1/content');

    notificationsService.actorRef.mockResolvedValueOnce(null);
    await service.sendForNotification(makeRow({ priority: 'high' }), 0);
    const fallback = JSON.parse(String(sender.mock.calls[1]?.[1])) as {
      notification: { icon: string };
    };
    expect(fallback.notification.icon).toContain('/icons/icon-192.png');
  });

  it('не шлёт фоновый low, уважает DND, маскирует конфиденциальные, чистит 410 и битые ключи', async () => {
    enablePushEnv();
    const service = makeService();

    await service.sendForNotification(makeRow({ priority: 'low' }), 0);
    expect(sender).not.toHaveBeenCalled();

    notificationsService.shouldDeliver.mockResolvedValueOnce(false);
    await service.sendForNotification(makeRow({ priority: 'high' }), 0);
    expect(sender).not.toHaveBeenCalled();

    privacy.shouldMask.mockResolvedValueOnce(true);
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
      {
        id: 'sub-bad-key',
        userId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        endpoint: 'https://fcm.googleapis.com/fcm/send/bad-3',
        p256dh: 'broken',
        auth: 'broken',
        userAgent: 'Broken',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    sender
      .mockResolvedValueOnce({ statusCode: 201 })
      .mockRejectedValueOnce(Object.assign(new Error('Gone'), { statusCode: 410 }))
      .mockRejectedValueOnce(new Error('The subscription p256dh value should be 65 bytes long'));

    await service.sendForNotification(
      makeRow({ priority: 'high', source_type: 'letter', preview: 'Тайный контракт' }),
      0,
    );

    expect(sender).toHaveBeenCalledTimes(3);
    const sentPayload = String(sender.mock.calls[0]?.[1] ?? '');
    expect(sentPayload).toContain(ui.mobile.push.redactedLetter);
    expect(sentPayload).not.toContain('Тайный контракт');
    expect(
      (JSON.parse(sentPayload) as { notification: { icon: string } }).notification.icon,
    ).toContain('/icons/icon-192.png');
    expect(sender.mock.calls[0]?.[2]).toMatchObject({ urgency: 'high' });
    expect(sender.mock.calls[0]?.[2]?.agent).toBeDefined();
    expect(pushRepo.deleteByIds).toHaveBeenCalledWith(['sub-gone', 'sub-bad-key']);
    expect(notificationsRepo.recordDelivery).toHaveBeenCalledWith(
      '99999999-9999-9999-9999-999999999999',
      'push',
      0,
    );
  });
});
