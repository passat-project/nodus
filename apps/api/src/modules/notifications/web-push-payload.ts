import { isIP } from 'node:net';
import {
  stripMentionTokens,
  stripRichTextToPlain,
  ui,
  type NotificationKind,
} from '@nodus/contracts';

import type { NotificationRow } from './notifications.repository.js';

/** Потолок длины тела push-уведомления (символы; компактно на экране блокировки iOS/Android). */
const PUSH_BODY_MAX = 180;

/**
 * Проверяет, что IPv4-адрес относится к локальному, приватному или служебному диапазону
 * (SSRF-защита: сервер не должен отправлять push-запросы во внутреннюю сеть компании).
 */
function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  return false;
}

/** Проверяет, что IPv6-адрес относится к loopback, ULA или link-local диапазону. */
function isPrivateIpv6(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (normalized === '::1' || normalized === '::') return true;
  if (normalized.startsWith('fe8') || normalized.startsWith('fe9')) return true;
  if (normalized.startsWith('fea') || normalized.startsWith('feb')) return true;
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
  if (normalized.startsWith('::ffff:')) {
    return isPrivateIpv4(normalized.slice('::ffff:'.length));
  }
  return false;
}

/**
 * Валидирует URL push-подписки перед сохранением и отправкой (#1283, SSRF-защита):
 * разрешён только публичный `https://` без userinfo, без localhost/внутренних суффиксов
 * и без приватных IP-адресов.
 */
export function isSafePushEndpoint(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!host || host === 'localhost' || host.endsWith('.localhost')) return false;
    if (host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.lan')) {
      return false;
    }
    const ipFamily = isIP(host);
    if (ipFamily === 4) return !isPrivateIpv4(host);
    if (ipFamily === 6) return !isPrivateIpv6(host);
    return host.includes('.');
  } catch {
    return false;
  }
}

/** Строит относительный маршрут портала для перехода по клику на push-уведомление. */
export function buildNotificationPath(
  row: Pick<NotificationRow, 'source_type' | 'source_id' | 'conversation_id' | 'thread_root_id'>,
): string {
  if (row.conversation_id) {
    return row.thread_root_id
      ? `/chat/${row.conversation_id}?thread=${row.thread_root_id}`
      : `/chat/${row.conversation_id}`;
  }
  if (row.source_type === 'task') return `/tasks?cards=task:${row.source_id}`;
  if (row.source_type === 'letter') return `/letters?cards=letter:${row.source_id}`;
  return '/home';
}

/** Возвращает абсолютный URL для Declarative Web Push (`navigate`), если задан `publicOrigin`. */
function resolveNavigateUrl(path: string, publicOrigin?: string): string {
  if (!publicOrigin) return path;
  try {
    return new URL(path, publicOrigin).href;
  } catch {
    return path;
  }
}

/** Очищает и обрезает превью уведомления до безопасной длины экрана блокировки. */
function cleanBodyText(raw: string | null): string {
  if (!raw) return '';
  const cleaned = stripRichTextToPlain(stripMentionTokens(raw)).replace(/\s+/g, ' ').trim();
  if (cleaned.length <= PUSH_BODY_MAX) return cleaned;
  return `${cleaned.slice(0, PUSH_BODY_MAX - 1).trimEnd()}…`;
}

/** Тег группировки уведомлений на экране блокировки (модель Telegram/Slack). */
function buildNotificationTag(
  row: Pick<NotificationRow, 'id' | 'priority' | 'source_type' | 'source_id' | 'conversation_id'>,
): string {
  // Срочные («Важные») уведомления не затирают друг друга.
  if (row.priority === 'urgent') return `urgent:${row.id}`;
  if (row.conversation_id) return `chat:${row.conversation_id}`;
  return `${row.source_type}:${row.source_id}`;
}

export interface DeclarativePushPayload {
  web_push: 8030;
  notification: {
    title: string;
    body: string;
    lang: 'ru';
    dir: 'ltr';
    navigate: string;
    tag: string;
    silent: false;
    app_badge: string;
    data: {
      url: string;
      notificationId: string;
      priority: string;
      renotify: boolean;
      badge: number;
    };
  };
}

/**
 * Собирает единый payload в стандарте Apple Declarative Web Push (`web_push: 8030`, RFC 8030),
 * обратно совместимый с `sw.js` на Android Chrome и iOS 16.4–18.3 (#1283):
 * - на iOS 18.4+ / iOS 26 Safari показывает уведомление и обновляет `app_badge` нативно без SW;
 * - на Android и старых iOS Service Worker читает `payload.notification` и вызывает `showNotification`.
 */
export function buildDeclarativePushPayload(params: {
  row: Pick<
    NotificationRow,
    | 'id'
    | 'priority'
    | 'kind'
    | 'source_type'
    | 'source_id'
    | 'conversation_id'
    | 'conversation_title'
    | 'thread_root_id'
    | 'preview'
    | 'urgent_text'
  >;
  actorName: string | null;
  badgeCount: number;
  publicOrigin?: string;
}): DeclarativePushPayload {
  const { row, actorName, badgeCount, publicOrigin } = params;
  const kindTitle =
    ui.notifications.kindTitles[row.kind as NotificationKind] ?? ui.notifications.detailTitle;

  // Заголовок как в Telegram/Slack: для чатов — название беседы или имя отправителя;
  // для задач/писем — понятный тип события (имя автора добавляется в тело, если есть).
  let title = kindTitle;
  if (row.conversation_id) {
    title = row.conversation_title || actorName || kindTitle;
    if (row.priority === 'urgent') {
      title = `${ui.notifications.priorityUrgent}: ${title}`;
    }
  } else if (row.priority === 'urgent') {
    title = `${ui.notifications.priorityUrgent}: ${kindTitle}`;
  }

  const rawText = row.priority === 'urgent' ? (row.urgent_text ?? row.preview) : row.preview;
  const text = cleanBodyText(rawText);
  let body = text;
  if (row.conversation_id && row.conversation_title && actorName && text) {
    body = `${actorName}: ${text}`;
  } else if (!body) {
    body = actorName ? `${actorName} · ${kindTitle}` : kindTitle;
  }

  const path = buildNotificationPath(row);
  const safeBadge = Math.max(0, Math.round(badgeCount));

  return {
    web_push: 8030,
    notification: {
      title,
      body,
      lang: 'ru',
      dir: 'ltr',
      navigate: resolveNavigateUrl(path, publicOrigin),
      tag: buildNotificationTag(row),
      silent: false,
      app_badge: String(safeBadge),
      data: {
        url: path,
        notificationId: row.id,
        priority: row.priority,
        renotify: true,
        badge: safeBadge,
      },
    },
  };
}
