import { describe, expect, it } from 'vitest';
import { ui } from '@nodus/contracts';

import {
  buildDeclarativePushPayload,
  buildNotificationPath,
  isPublicRoutableIp,
  isSafePushEndpoint,
} from './web-push-payload.js';

describe('isSafePushEndpoint и isPublicRoutableIp (SSRF-защита Web Push, #1283)', () => {
  it('принимает официальные HTTPS push-провайдеры на порту 443', () => {
    expect(isSafePushEndpoint('https://fcm.googleapis.com/fcm/send/abc123')).toBe(true);
    expect(isSafePushEndpoint('https://fcm.googleapis.com:443/fcm/send/abc123')).toBe(true);
    expect(isSafePushEndpoint('https://web.push.apple.com/QBj123')).toBe(true);
    expect(isSafePushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/xyz')).toBe(true);
    expect(isSafePushEndpoint('https://wns2-par02p.notify.windows.com/w/?token=1')).toBe(true);
  });

  it('отклоняет не-HTTPS, произвольные домены, trailing dot, нестандартные порты, userinfo и IP', () => {
    for (const url of [
      'http://fcm.googleapis.com/fcm/send/abc',
      'https://evil.example.com/push',
      'https://127.0.0.1.nip.io/push',
      'https://fcm.googleapis.com./fcm/send/abc',
      'https://fcm.googleapis.com:8443/fcm/send/abc',
      'https://user:pass@fcm.googleapis.com/fcm/send/abc',
      'https://localhost/push',
      'https://localhost./push',
      'https://127.0.0.1/push',
      'https://192.168.1.94/push',
      'https://[64:ff9b::127.0.0.1]/push',
      'not-a-url',
    ]) {
      expect(isSafePushEndpoint(url), url).toBe(false);
    }
  });

  it('отличает публичные IP от приватных/зарезервированных IPv4 и IPv6 (NAT64/6to4/multicast)', () => {
    expect(isPublicRoutableIp('142.250.74.206')).toBe(true);
    expect(isPublicRoutableIp('2606:4700:4700::1111')).toBe(true);
    for (const ip of [
      '127.0.0.1',
      '10.0.0.1',
      '172.16.0.1',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '198.18.0.1',
      '224.0.0.1',
      '240.0.0.1',
      '0.0.0.0',
      '::1',
      '::',
      'fe80::1',
      'fd00::1',
      'ff02::1',
      '100::1',
      '64:ff9b::7f00:1',
      '2002:7f00:1::1',
      '::ffff:127.0.0.1',
      'not-an-ip',
    ]) {
      expect(isPublicRoutableIp(ip), ip).toBe(false);
    }
  });
});

describe('buildNotificationPath и buildDeclarativePushPayload', () => {
  it('строит корректные маршруты для чата, треда, задачи, письма, проекта и правила', () => {
    expect(
      buildNotificationPath({
        source_type: 'chat',
        source_id: 'c1',
        conversation_id: 'c1',
        thread_root_id: null,
      }),
    ).toBe('/chat/c1');
    expect(
      buildNotificationPath({
        source_type: 'chat',
        source_id: 'c1',
        conversation_id: 'c1',
        thread_root_id: 'm1',
      }),
    ).toBe('/chat/c1?thread=m1');
    expect(
      buildNotificationPath({
        source_type: 'task',
        source_id: 't1',
        conversation_id: null,
        thread_root_id: null,
      }),
    ).toBe('/tasks?cards=task:t1');
    expect(
      buildNotificationPath({
        source_type: 'letter',
        source_id: 'l1',
        conversation_id: null,
        thread_root_id: null,
      }),
    ).toBe('/letters?cards=letter:l1');
    expect(
      buildNotificationPath({
        source_type: 'project',
        source_id: 'p1',
        conversation_id: null,
        thread_root_id: null,
      }),
    ).toBe('/projects?cards=project:p1');
    // Правило отключилось (#1110): тип процесса и вкладка «Правила».
    expect(
      buildNotificationPath({
        source_type: 'workflow',
        source_id: 'wf-1',
        conversation_id: null,
        thread_root_id: null,
        rule_id: 'rule-1',
      }),
    ).toBe('/automation?workflow=wf-1&rule=rule-1');
    // Старая запись без rule_id — только тип.
    expect(
      buildNotificationPath({
        source_type: 'workflow',
        source_id: 'wf-1',
        conversation_id: null,
        thread_root_id: null,
        rule_id: null,
      }),
    ).toBe('/automation?workflow=wf-1');
  });

  it('собирает Declarative Web Push (8030) с очисткой markdown/упоминаний и группировкой по tag', () => {
    const payload = buildDeclarativePushPayload({
      row: {
        id: 'n-1',
        priority: 'high',
        kind: 'chat.mention',
        source_type: 'chat',
        source_id: 'c-1',
        conversation_id: 'c-1',
        conversation_title: 'Проект АЭС',
        thread_root_id: null,
        preview:
          '**Срочно** @[Иванов Иван](user:11111111-1111-4111-8111-111111111111) проверь смету',
        urgent_text: null,
      },
      actorName: 'Петров Пётр',
      badgeCount: 5,
      publicOrigin: 'https://nodus.by',
    });

    expect(payload.web_push).toBe(8030);
    expect(payload.notification.title).toBe('Проект АЭС');
    expect(payload.notification.body).toBe('Петров Пётр: Срочно Иванов Иван проверь смету');
    expect(payload.notification.navigate).toBe('https://nodus.by/chat/c-1');
    expect(payload.notification.tag).toBe('chat:c-1');
    expect(payload.notification.app_badge).toBe('5');
  });

  it('иконка — аватар отправителя с фолбэком на логотип и без внешних URL (#1325)', () => {
    const base = {
      row: {
        id: 'n-icon',
        priority: 'high',
        kind: 'chat.mention',
        source_type: 'chat',
        source_id: 'c-1',
        conversation_id: 'c-1',
        conversation_title: 'Проект',
        thread_root_id: null,
        preview: 'текст',
        urgent_text: null,
      },
      actorName: 'Анна',
      badgeCount: 1,
      publicOrigin: 'https://nodus.by',
    } as const;

    expect(
      buildDeclarativePushPayload({
        ...base,
        actorAvatarUrl: '/api/v1/files/avatar-1/content?sig=abc',
      }).notification.icon,
    ).toBe('https://nodus.by/api/v1/files/avatar-1/content?sig=abc');

    expect(buildDeclarativePushPayload({ ...base, actorAvatarUrl: null }).notification.icon).toBe(
      'https://nodus.by/icons/icon-192.png',
    );
    expect(
      buildDeclarativePushPayload({
        ...base,
        actorAvatarUrl: 'https://evil.example/photo.png',
      }).notification.icon,
    ).toBe('https://nodus.by/icons/icon-192.png');
    expect(
      buildDeclarativePushPayload({
        ...base,
        actorAvatarUrl: '/\t/evil.example/photo.png',
      }).notification.icon,
    ).toBe('https://nodus.by/icons/icon-192.png');
    expect(
      buildDeclarativePushPayload({
        ...base,
        actorAvatarUrl: '/api/v1/files/avatar-1/content?sig=abc',
        masked: true,
      }).notification.icon,
    ).toBe('https://nodus.by/icons/icon-192.png');
  });

  it('при masked=true скрывает тему, название беседы, автора и текст на экране блокировки', () => {
    const letterPush = buildDeclarativePushPayload({
      row: {
        id: 'n-secret-1',
        priority: 'high',
        kind: 'letter.received',
        source_type: 'letter',
        source_id: 'l-1',
        conversation_id: null,
        conversation_title: null,
        thread_root_id: null,
        preview: 'Секретный договор № 999 на 5 млн',
        urgent_text: null,
      },
      actorName: 'Директор',
      badgeCount: 2,
      masked: true,
    });
    expect(letterPush.notification.title).toBe('Nodus');
    expect(letterPush.notification.body).toBe(ui.mobile.push.redactedLetter);
    expect(JSON.stringify(letterPush)).not.toContain('Секретный договор');
    expect(JSON.stringify(letterPush)).not.toContain('Директор');

    const urgentSecretPush = buildDeclarativePushPayload({
      row: {
        id: 'n-secret-2',
        priority: 'urgent',
        kind: 'urgent.message',
        source_type: 'chat',
        source_id: 'c-secret',
        conversation_id: 'c-secret',
        conversation_title: 'Секретный проект X',
        thread_root_id: null,
        preview: 'Конфиденциально',
        urgent_text: 'Закрытая смета объекта',
      },
      actorName: 'ГИП',
      badgeCount: 1,
      masked: true,
    });
    expect(urgentSecretPush.notification.title).toBe(`${ui.notifications.priorityUrgent}: Nodus`);
    expect(urgentSecretPush.notification.body).toBe(ui.mobile.push.redactedGeneric);
    expect(JSON.stringify(urgentSecretPush)).not.toContain('Секретный проект');
    expect(JSON.stringify(urgentSecretPush)).not.toContain('Закрытая смета');
  });

  it('отсутствия (#1485): строит маршрут inbox/mine по kind и скрывает причину отказа на экране блокировки', () => {
    for (const kind of [
      'absence.requested',
      'absence.requested_urgent',
      'absence.reminder_hr',
      'absence.reminder_urgent',
    ]) {
      expect(
        buildNotificationPath({
          source_type: 'absence',
          source_id: 'abs-1',
          conversation_id: null,
          thread_root_id: null,
          kind,
        }),
      ).toBe('/company?view=absences&requests=inbox&requestId=abs-1');
    }

    for (const kind of ['absence.approved', 'absence.rejected', 'absence.reminder_employee']) {
      expect(
        buildNotificationPath({
          source_type: 'absence',
          source_id: 'abs-2',
          conversation_id: null,
          thread_root_id: null,
          kind,
        }),
      ).toBe('/company?view=absences&requests=mine&requestId=abs-2');
    }

    const rejectedPush = buildDeclarativePushPayload({
      row: {
        id: 'n-abs-rej',
        priority: 'high',
        kind: 'absence.rejected',
        source_type: 'absence',
        source_id: 'abs-2',
        conversation_id: null,
        conversation_title: null,
        thread_root_id: null,
        preview: 'Трудовой отпуск, 10.01.2027 – 20.01.2027 · Отклонено: Некому замещать в отделе',
        urgent_text: null,
      },
      actorName: 'Кадровик',
      badgeCount: 1,
      publicOrigin: 'https://nodus.by',
      masked: false,
    });

    expect(rejectedPush.notification.body).toBe(
      'Заявка на отсутствие отклонена — откройте Nodus для просмотра причины',
    );
    expect(rejectedPush.notification.body).not.toContain('Некому замещать');
    expect(rejectedPush.notification.navigate).toBe(
      'https://nodus.by/company?view=absences&requests=mine&requestId=abs-2',
    );
  });

  it('использует subject_title как заголовок пуша задачи и скрывает его при masked: true (#1626)', () => {
    const taskPush = buildDeclarativePushPayload({
      row: {
        id: 'n-task-1',
        priority: 'high',
        kind: 'task.deadline_changed',
        source_type: 'task',
        source_id: 'task-1',
        conversation_id: null,
        conversation_title: null,
        thread_root_id: null,
        subject_title: 'Разработать платформу NormaCore',
        preview: 'Срок изменён: до 22.12 17:00',
        urgent_text: null,
      },
      actorName: 'Иван Петров',
      badgeCount: 1,
      publicOrigin: 'https://nodus.by',
      masked: false,
    });
    expect(taskPush.notification.title).toBe('Разработать платформу NormaCore');
    expect(taskPush.notification.body).toBe('Срок изменён: до 22.12 17:00 · Иван Петров');

    const maskedPush = buildDeclarativePushPayload({
      row: {
        id: 'n-task-2',
        priority: 'high',
        kind: 'task.deadline_changed',
        source_type: 'task',
        source_id: 'task-2',
        conversation_id: null,
        conversation_title: null,
        thread_root_id: null,
        subject_title: 'Секретная задача',
        preview: 'Срок изменён: до 22.12 17:00',
        urgent_text: null,
      },
      actorName: 'Иван Петров',
      badgeCount: 1,
      publicOrigin: 'https://nodus.by',
      masked: true,
    });
    expect(JSON.stringify(maskedPush)).not.toContain('Секретная задача');
  });
});
