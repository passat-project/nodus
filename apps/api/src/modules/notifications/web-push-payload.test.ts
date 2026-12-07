import { describe, expect, it } from 'vitest';

import {
  buildDeclarativePushPayload,
  buildNotificationPath,
  isSafePushEndpoint,
} from './web-push-payload.js';

describe('web-push-payload', () => {
  it('пропускает только публичные HTTPS endpoint и блокирует SSRF/приватные адреса', () => {
    expect(isSafePushEndpoint('https://fcm.googleapis.com/fcm/send/abc123')).toBe(true);
    expect(isSafePushEndpoint('https://web.push.apple.com/QABCDEF')).toBe(true);
    expect(isSafePushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/xyz')).toBe(true);

    // Опасные/приватные адреса обязаны отклоняться.
    expect(isSafePushEndpoint('http://fcm.googleapis.com/fcm/send/abc')).toBe(false);
    expect(isSafePushEndpoint('https://localhost/push')).toBe(false);
    expect(isSafePushEndpoint('https://127.0.0.1/push')).toBe(false);
    expect(isSafePushEndpoint('https://10.0.0.5/push')).toBe(false);
    expect(isSafePushEndpoint('https://192.168.1.94/push')).toBe(false);
    expect(isSafePushEndpoint('https://172.16.0.10/push')).toBe(false);
    expect(isSafePushEndpoint('https://169.254.169.254/latest/meta-data')).toBe(false);
    expect(isSafePushEndpoint('https://[::1]/push')).toBe(false);
    expect(isSafePushEndpoint('https://nodus-api.internal/push')).toBe(false);
    expect(isSafePushEndpoint('https://user:pass@fcm.googleapis.com/push')).toBe(false);
  });

  it('строит точные маршруты перехода для чата, треда, задачи и письма', () => {
    expect(
      buildNotificationPath({
        source_type: 'message',
        source_id: 's1',
        conversation_id: 'c1',
        thread_root_id: null,
      }),
    ).toBe('/chat/c1');
    expect(
      buildNotificationPath({
        source_type: 'message',
        source_id: 's1',
        conversation_id: 'c1',
        thread_root_id: 't1',
      }),
    ).toBe('/chat/c1?thread=t1');
    expect(
      buildNotificationPath({
        source_type: 'task',
        source_id: 'task-1',
        conversation_id: null,
        thread_root_id: null,
      }),
    ).toBe('/tasks?cards=task:task-1');
    expect(
      buildNotificationPath({
        source_type: 'letter',
        source_id: 'let-1',
        conversation_id: null,
        thread_root_id: null,
      }),
    ).toBe('/letters?cards=letter:let-1');
  });

  it('собирает стандартный Declarative Web Push JSON (web_push: 8030) с тегом, бейджем и чистым текстом', () => {
    const payload = buildDeclarativePushPayload({
      row: {
        id: 'notif-1',
        priority: 'high',
        kind: 'chat.mention',
        source_type: 'message',
        source_id: 'msg-1',
        conversation_id: 'conv-1',
        conversation_title: 'Объект 05-26',
        thread_root_id: null,
        preview: '**Срочно** проверь чертежи @[Иван](user:11111111-1111-1111-1111-111111111111)',
        urgent_text: null,
      },
      actorName: 'Анна Соколова',
      badgeCount: 4,
      publicOrigin: 'https://nodus.by',
    });

    expect(payload.web_push).toBe(8030);
    expect(payload.notification.title).toBe('Объект 05-26');
    expect(payload.notification.body).toBe('Анна Соколова: Срочно проверь чертежи Иван');
    expect(payload.notification.navigate).toBe('https://nodus.by/chat/conv-1');
    expect(payload.notification.tag).toBe('chat:conv-1');
    expect(payload.notification.app_badge).toBe('4');
    expect(payload.notification.silent).toBe(false);
    expect(payload.notification.data.url).toBe('/chat/conv-1');
    expect(payload.notification.data.badge).toBe(4);
  });

  it('для urgent не склеивает тег, берёт urgent_text и подписывает «Важное»', () => {
    const payload = buildDeclarativePushPayload({
      row: {
        id: 'notif-urgent-9',
        priority: 'urgent',
        kind: 'urgent.message',
        source_type: 'message',
        source_id: 'msg-9',
        conversation_id: 'conv-2',
        conversation_title: null,
        thread_root_id: null,
        preview: 'Коротко',
        urgent_text: 'А'.repeat(250),
      },
      actorName: 'Дмитрий Козлов',
      badgeCount: 1,
    });

    expect(payload.notification.title).toContain('Дмитрий Козлов');
    expect(payload.notification.tag).toBe('urgent:notif-urgent-9');
    expect(payload.notification.body.length).toBeLessThanOrEqual(180);
    expect(payload.notification.body.endsWith('…')).toBe(true);
  });
});
