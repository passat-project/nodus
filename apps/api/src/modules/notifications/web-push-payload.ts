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

/** Точные домены официальных Web Push-провайдеров (RFC 8030). */
const ALLOWED_PUSH_EXACT_HOSTS = new Set([
  'fcm.googleapis.com',
  'android.googleapis.com',
  'updates.push.services.mozilla.com',
  'push.services.mozilla.com',
]);

/** Доверенные суффиксы поддоменов официальных Web Push-провайдеров (APNs, Mozilla, WNS). */
const ALLOWED_PUSH_HOST_SUFFIXES = [
  '.push.apple.com',
  '.push.services.mozilla.com',
  '.notify.windows.com',
] as const;

/**
 * Проверяет, что IPv4-адрес относится к локальному, приватному или зарезервированному диапазону
 * (SSRF-защита: блокирует RFC 1918, loopback, link-local, CGNAT, benchmark, multicast, reserved).
 */
function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT (RFC 6598)
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC 1918
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF / TEST-NET-1
  if (a === 192 && b === 168) return true; // RFC 1918
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark (RFC 2544)
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast (224/4) и reserved (240/4)
  return false;
}

/**
 * Проверяет, что IPv6-адрес относится к непубличному диапазону:
 * loopback, unspecified, link-local, ULA, multicast, NAT64, 6to4, discard, documentation, IPv4-mapped.
 */
function isPrivateIpv6(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (normalized === '::1' || normalized === '::') return true;
  if (normalized.startsWith('fe8') || normalized.startsWith('fe9')) return true;
  if (normalized.startsWith('fea') || normalized.startsWith('feb')) return true;
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
  if (normalized.startsWith('ff')) return true; // multicast (ff00::/8)
  if (normalized.startsWith('100::')) return true; // discard-only (RFC 6666)
  if (normalized.startsWith('64:ff9b:')) return true; // NAT64 (RFC 6052 / RFC 8215)
  if (normalized.startsWith('2002:')) return true; // 6to4 (может инкапсулировать приватный IPv4)
  if (normalized.startsWith('2001:db8:')) return true; // documentation
  if (normalized.startsWith('::ffff:')) {
    const mapped = normalized.slice('::ffff:'.length);
    return isPrivateIpv4(mapped);
  }
  return false;
}

/**
 * Возвращает `true` только для публично маршрутизируемых IPv4/IPv6 адресов.
 * Используется в кастомном `https.Agent.lookup` для защиты от DNS rebinding (#1283).
 */
export function isPublicRoutableIp(ip: string): boolean {
  const clean = ip.trim().replace(/^\[|\]$/g, '');
  const family = isIP(clean);
  if (family === 4) return !isPrivateIpv4(clean);
  if (family === 6) return !isPrivateIpv6(clean);
  return false;
}

/** Проверяет, принадлежит ли хост официальному Web Push-провайдеру. */
function isAllowedPushHost(host: string): boolean {
  if (!host || host.endsWith('.')) return false;
  if (isIP(host) !== 0) return false;
  if (ALLOWED_PUSH_EXACT_HOSTS.has(host)) return true;
  return ALLOWED_PUSH_HOST_SUFFIXES.some(
    (suffix) => host.endsWith(suffix) && host.length > suffix.length,
  );
}

/**
 * Валидирует URL push-подписки перед сохранением и отправкой (#1283, SSRF-защита):
 * - строго `https://` на стандартном порту 443 (или без указания порта);
 * - без userinfo (`user:pass@`) и без завершающей точки (trailing dot);
 * - хост строго из белого списка официальных Web Push-провайдеров (APNs, FCM, Mozilla, WNS).
 */
export function isSafePushEndpoint(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (parsed.port !== '' && parsed.port !== '443') return false;
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return isAllowedPushHost(host);
  } catch {
    return false;
  }
}

/** Строит относительный маршрут портала для перехода по клику на push-уведомление. */
export function buildNotificationPath(
  row: Pick<NotificationRow, 'source_type' | 'source_id' | 'conversation_id' | 'thread_root_id'> & {
    rule_id?: string | null;
    kind?: string;
    message_id?: string | null;
  },
): string {
  if (row.conversation_id) {
    const params = new URLSearchParams();
    if (row.thread_root_id) params.set('thread', row.thread_root_id);
    // Для реакций ведём прямо к целевому сообщению (может быть высоко в истории, #1845).
    if (row.kind === 'chat.reaction' && row.message_id) params.set('message', row.message_id);
    const qs = params.toString();
    return qs ? `/chat/${row.conversation_id}?${qs}` : `/chat/${row.conversation_id}`;
  }
  if (row.source_type === 'task') return `/tasks?cards=task:${row.source_id}`;
  if (row.source_type === 'letter') return `/letters?cards=letter:${row.source_id}`;
  if (row.source_type === 'project') return `/projects?cards=project:${row.source_id}`;
  // Согласование отсутствий (#1485): кадровикам — «Входящие», сотруднику — «Мои».
  if (row.source_type === 'absence') {
    const tab =
      row.kind === 'absence.requested' ||
      row.kind === 'absence.requested_urgent' ||
      row.kind === 'absence.reminder_hr' ||
      row.kind === 'absence.reminder_urgent'
        ? 'inbox'
        : 'mine';
    return `/company?view=absences&requests=${tab}&requestId=${encodeURIComponent(row.source_id)}`;
  }
  // Правило отключилось (#1110): клик по push открывает тип → «Правила».
  if (row.source_type === 'workflow') {
    const workflow = encodeURIComponent(row.source_id);
    const rule = row.rule_id ? `&rule=${encodeURIComponent(row.rule_id)}` : '';
    return `/automation?workflow=${workflow}${rule}`;
  }
  return '/home';
}

/** Одноразовый маркер перехода по Web Push для немедленного автопрочтения (#1837). */
export const WEB_PUSH_OPEN_PARAM = 'nodus_push_open';

/** Добавляет одноразовый маркер клика по пушу к относительному маршруту портала (#1837). */
export function appendPushOpenMarker(path: string): string {
  const hashIndex = path.indexOf('#');
  const base = hashIndex >= 0 ? path.slice(0, hashIndex) : path;
  const hash = hashIndex >= 0 ? path.slice(hashIndex) : '';
  const sep = base.includes('?') ? '&' : '?';
  return `${base}${sep}${WEB_PUSH_OPEN_PARAM}=1${hash}`;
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

/** Проверяет наличие управляющих ASCII-символов (0x00–0x1F, 0x7F), которые WHATWG URL вырезает. */
function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/** Иконка уведомления (#1325): только same-origin путь аватара, иначе логотип.
 *  Внешние URL, управляющие символы, `javascript:` и `blob:` в `icon` не пускаем. */
function resolveIconUrl(actorAvatarUrl: string | null | undefined, publicOrigin?: string): string {
  const fallback = '/icons/icon-192.png';
  const fallbackHref = resolveNavigateUrl(fallback, publicOrigin);
  if (
    !actorAvatarUrl ||
    hasControlChar(actorAvatarUrl) ||
    !actorAvatarUrl.startsWith('/') ||
    actorAvatarUrl.startsWith('//') ||
    actorAvatarUrl.startsWith('/\\')
  ) {
    return fallbackHref;
  }
  if (!publicOrigin) return actorAvatarUrl;
  try {
    const origin = new URL(publicOrigin).origin;
    const resolved = new URL(actorAvatarUrl, origin);
    return resolved.origin === origin ? resolved.href : fallbackHref;
  } catch {
    return fallbackHref;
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
    /** Иконка-аватар отправителя или логотип Nodus (#1325). */
    icon: string;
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
 * - при `masked: true` (конфиденциальное письмо, секретный проект, конфиденциальная задача)
 *   отправляет строго обезличенный текст без темы, названия чата, имени автора и превью;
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
    | 'subject_title'
    | 'urgent_text'
  > & { rule_id?: string | null; message_id?: string | null };
  actorName: string | null;
  /** Подписанный same-origin avatar автора (#1325); null — системное событие. */
  actorAvatarUrl?: string | null;
  badgeCount: number;
  publicOrigin?: string;
  /** Скрыть содержимое уведомления (конфиденциальное письмо / секретный проект). */
  masked?: boolean;
}): DeclarativePushPayload {
  const { row, actorName, actorAvatarUrl, badgeCount, publicOrigin, masked = false } = params;
  const path = appendPushOpenMarker(buildNotificationPath(row));
  const safeBadge = Math.max(0, Math.round(badgeCount));
  const icon = resolveIconUrl(masked ? null : actorAvatarUrl, publicOrigin);

  let title: string;
  let body: string;

  if (masked) {
    title = row.priority === 'urgent' ? `${ui.notifications.priorityUrgent}: Nodus` : 'Nodus';
    body =
      row.source_type === 'letter' ? ui.mobile.push.redactedLetter : ui.mobile.push.redactedGeneric;
  } else {
    const kindTitle =
      ui.notifications.kindTitles[row.kind as NotificationKind] ?? ui.notifications.detailTitle;

    // Заголовок как в Telegram/Slack: для чатов — название беседы или имя отправителя;
    // для задач/писем/встреч — название объекта (subject_title) или понятный тип события.
    const subjectTitle = row.subject_title?.trim() || null;
    title = subjectTitle ?? kindTitle;
    if (row.conversation_id) {
      title = row.conversation_title || actorName || kindTitle;
      if (row.priority === 'urgent') {
        title = `${ui.notifications.priorityUrgent}: ${title}`;
      }
    } else if (row.priority === 'urgent') {
      title = `${ui.notifications.priorityUrgent}: ${subjectTitle ?? kindTitle}`;
    }

    if (row.kind === 'absence.rejected') {
      // Не светим личную причину отказа (decisionComment) на экране блокировки (#1485).
      body = 'Заявка на отсутствие отклонена — откройте Nodus для просмотра причины';
    } else {
      const rawText = row.priority === 'urgent' ? (row.urgent_text ?? row.preview) : row.preview;
      const text = cleanBodyText(rawText);
      body = text;
      if (row.conversation_id && row.conversation_title && actorName && text) {
        body = `${actorName}: ${text}`;
      } else if (subjectTitle && actorName && text && !text.includes(actorName)) {
        body = `${text} · ${actorName}`;
      } else if (!body) {
        body = actorName ? `${actorName} · ${kindTitle}` : kindTitle;
      }
    }
  }

  return {
    web_push: 8030,
    notification: {
      title,
      body,
      icon,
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
