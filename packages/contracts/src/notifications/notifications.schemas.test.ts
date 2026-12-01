import { describe, expect, it } from 'vitest';

import { notificationSnapshotSchema } from './notification-events.js';
import { notificationSettingsSchema } from './notifications.schemas.js';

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
});
