import { describe, expect, it } from 'vitest';

import {
  NOTIFICATION_DISPATCH_BATCH_MAX_ITEMS,
  notificationDispatchBatchPayloadSchema,
  notificationSnapshotSchema,
} from './notification-events.js';
import {
  listNotificationsQuerySchema,
  notificationSettingsSchema,
  pushSubscriptionKeysSchema,
  updateNotificationSettingsBodySchema,
} from './notifications.schemas.js';

/** DND-время (#843): «99:99» — не время суток, только 00:00…23:59. */
describe('notificationSettingsSchema: время «не беспокоить»', () => {
  const settings = (start: string, end: string) =>
    notificationSettingsSchema.safeParse({ dndEnabled: true, dndStart: start, dndEnd: end });

  it('принимает границы суток', () => {
    expect(settings('00:00', '23:59').success).toBe(true);
    expect(settings('09:05', '18:00').success).toBe(true);
  });

  it('отклоняет несуществующее время', () => {
    for (const [start, end] of [
      ['99:99', '18:00'],
      ['24:00', '18:00'],
      ['09:60', '18:00'],
      ['9:00', '18:00'],
      ['09:00', '18:00:00'],
    ]) {
      expect(settings(start!, end!), `${start}–${end}`).toMatchObject({ success: false });
    }
  });

  it('подставляет дефолты звука в ответе и не затирает поля в частичном PATCH (#2017)', () => {
    const parsed = notificationSettingsSchema.parse({
      dndEnabled: true,
      dndStart: '22:00',
      dndEnd: '08:00',
    });
    expect(parsed.soundEnabled).toBe(true);
    expect(parsed.soundPreset).toBe('nodus');

    const patch = updateNotificationSettingsBodySchema.parse({ soundPreset: 'knock' });
    expect(patch).toEqual({ soundPreset: 'knock' });
    expect(updateNotificationSettingsBodySchema.safeParse({}).success).toBe(false);
    expect(updateNotificationSettingsBodySchema.safeParse({ soundPreset: 'unknown' }).success).toBe(
      false,
    );
  });
});

describe('listNotificationsQuerySchema: afterSeq как query-строка (W16-32)', () => {
  it('преобразует строковый afterSeq в целое число и отклоняет невалидные значения', () => {
    const ok = listNotificationsQuerySchema.safeParse({ afterSeq: '42', filter: 'all' });
    expect(ok.success && ok.data.afterSeq).toBe(42);
    expect(listNotificationsQuerySchema.safeParse({ afterSeq: '0' }).success).toBe(true);
    expect(listNotificationsQuerySchema.safeParse({ afterSeq: '-1' }).success).toBe(false);
    expect(listNotificationsQuerySchema.safeParse({ afterSeq: 'abc' }).success).toBe(false);
  });
});

describe('notificationSnapshotSchema: тихая доставка (#1142)', () => {
  const base = {
    notificationId: '11111111-1111-4111-8111-111111111111',
    userId: '22222222-2222-4222-8222-222222222222',
    priority: 'high',
    kind: 'chat.direct_message',
    sourceId: '33333333-3333-4333-8333-333333333333',
    conversationId: null,
    conversationTitle: null,
    messageId: null,
    threadRootId: null,
    preview: 'текст',
    actorName: 'Автор',
  };

  it('silent необязателен — старые продюсеры совместимы', () => {
    expect(notificationSnapshotSchema.safeParse(base).success).toBe(true);
  });

  it('silent=true — валидный тихий снимок', () => {
    const parsed = notificationSnapshotSchema.safeParse({ ...base, silent: true });
    expect(parsed.success && parsed.data.silent).toBe(true);
  });

  it('messageSeq — seq сообщения для гашения на другом устройстве (#771)', () => {
    const parsed = notificationSnapshotSchema.safeParse({ ...base, messageSeq: 12 });
    expect(parsed.success && parsed.data.messageSeq).toBe(12);
    expect(notificationSnapshotSchema.safeParse({ ...base, messageSeq: -1 }).success).toBe(false);
  });

  it('sourceUpdatedAt — маркер правки источника (#771)', () => {
    const parsed = notificationSnapshotSchema.safeParse({
      ...base,
      sourceUpdatedAt: '2026-12-01T10:00:00.000Z',
    });
    expect(parsed.success && parsed.data.sourceUpdatedAt).toBe('2026-12-01T10:00:00.000Z');
  });
});

describe('notificationDispatchBatchPayloadSchema (#1278, #1281)', () => {
  const shared = {
    sourceId: '33333333-3333-4333-8333-333333333333',
    conversationId: '44444444-4444-4444-8444-444444444444',
    conversationTitle: 'Общий',
    messageId: '55555555-5555-4555-8555-555555555555',
    threadRootId: null,
    preview: 'Привет',
    actorName: 'Автор',
  };
  const recipient = {
    notificationId: '11111111-1111-4111-8111-111111111111',
    userId: '22222222-2222-4222-8222-222222222222',
    priority: 'high' as const,
    kind: 'chat.mention' as const,
    seq: 1,
  };

  it('принимает компактный формат { shared, recipients } с опциональными silent и attempt', () => {
    const res = notificationDispatchBatchPayloadSchema.safeParse({
      shared,
      recipients: [recipient, { ...recipient, seq: 2, silent: true, attempt: 1 }],
    });
    expect(res.success).toBe(true);
  });

  it('сохраняет обратную совместимость с legacy-форматом { items }', () => {
    const res = notificationDispatchBatchPayloadSchema.safeParse({
      items: [{ snapshot: { ...shared, ...recipient }, attempt: 0, seq: 1 }],
    });
    expect(res.success).toBe(true);
  });

  it('отклоняет пустой массив, превышение лимита 200 и невалидный seq', () => {
    expect(
      notificationDispatchBatchPayloadSchema.safeParse({ shared, recipients: [] }).success,
    ).toBe(false);
    expect(notificationDispatchBatchPayloadSchema.safeParse({ items: [] }).success).toBe(false);
    expect(
      notificationDispatchBatchPayloadSchema.safeParse({
        shared,
        recipients: [{ ...recipient, seq: 0 }],
      }).success,
    ).toBe(false);
    const overflow = Array.from({ length: NOTIFICATION_DISPATCH_BATCH_MAX_ITEMS + 1 }, (_, i) => ({
      ...recipient,
      seq: i + 1,
    }));
    expect(
      notificationDispatchBatchPayloadSchema.safeParse({ shared, recipients: overflow }).success,
    ).toBe(false);
  });
});

describe('pushSubscriptionKeysSchema (RFC 8291, #1283)', () => {
  const validP256dhBytes = new Uint8Array(65);
  validP256dhBytes[0] = 0x04;
  for (let i = 1; i < 65; i += 1) validP256dhBytes[i] = i;
  const validP256dh = Buffer.from(validP256dhBytes).toString('base64url');
  const validAuth = Buffer.from(new Uint8Array(16).fill(7)).toString('base64url');

  it('принимает валидные ключи P-256 (65 байт, 0x04) и auth (16 байт)', () => {
    expect(
      pushSubscriptionKeysSchema.safeParse({ p256dh: validP256dh, auth: validAuth }).success,
    ).toBe(true);
  });

  it('отклоняет неверную длину, неверный префикс и мусорный base64url', () => {
    const wrongPrefix = new Uint8Array(validP256dhBytes);
    wrongPrefix[0] = 0x02;
    expect(
      pushSubscriptionKeysSchema.safeParse({
        p256dh: Buffer.from(wrongPrefix).toString('base64url'),
        auth: validAuth,
      }).success,
    ).toBe(false);
    expect(
      pushSubscriptionKeysSchema.safeParse({ p256dh: 'short-key', auth: validAuth }).success,
    ).toBe(false);
    expect(
      pushSubscriptionKeysSchema.safeParse({ p256dh: validP256dh, auth: 'too-short' }).success,
    ).toBe(false);
    expect(
      pushSubscriptionKeysSchema.safeParse({ p256dh: '!!!invalid!!!', auth: validAuth }).success,
    ).toBe(false);
  });
});
