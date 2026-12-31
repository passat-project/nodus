import { HttpResponse, http } from 'msw';
import {
  DEFAULT_NOTIFICATION_CATEGORIES,
  isNotificationCategoryBellEnabled,
  isNotificationCategoryTaskbarEnabled,
  mergeNotificationCategories,
  notificationCategoryOf,
  readNotificationsBySourceBodySchema,
  type Notification,
  type NotificationCategoriesSettings,
} from '@nodus/contracts';

import { demoBackgroundBulk, demoNotifications } from './notification-mock-data.js';

/** Живое мок-состояние журнала (#100, #2081): прочтения и настройки категорий мутируют данные,
 *  актёр — из живого auth-стора (покомпонентный режим). */
const readIds = new Set<string>();
let mockCategories: NotificationCategoriesSettings = DEFAULT_NOTIFICATION_CATEGORIES;

/**
 * Привязка демо-журнала к РЕАЛЬНЫМ беседам аккаунта (фидбек владельца
 * 01.10: клик по уведомлению должен открывать ИМЕННО тот чат). На деве
 * :5173 уведомления — мок, а чат живой; статические id бесед там не
 * существуют. Хендлеры однократно догружают список реальных бесед (тем же
 * авторизационным заголовком) и пересобирают демо-набор под них: direct
 * беседы получают kind'ы «личное/срочное» (+ имя собеседника из title),
 * группы/каналы — упоминания/низкий приоритет с настоящими названиями. Недоступен чат
 * (например, он тоже на моках без бесед) — статический набор как раньше.
 */
interface RealConv {
  id: string;
  type: string;
  title: string | null;
}

let realConvsCache: RealConv[] | null | undefined;
let boundCache: Notification[] | undefined;
let boundBulkCache: Notification[] | undefined;

async function loadRealConversations(request: Request): Promise<RealConv[] | null> {
  if (realConvsCache !== undefined) return realConvsCache;
  try {
    const res = await fetch('/api/v1/chat/conversations?limit=50', {
      headers: { authorization: request.headers.get('authorization') ?? '' },
    });
    if (!res.ok) throw new Error(`chat ${res.status}`);
    const json = (await res.json()) as { items?: RealConv[] };
    realConvsCache = Array.isArray(json.items) && json.items.length > 0 ? json.items : null;
  } catch {
    realConvsCache = null;
  }
  return realConvsCache;
}

/** Перепривязка одной записи к реальной беседе (id/название/собеседник). */
function bindItem(n: Notification, conv: RealConv, direct: boolean): Notification {
  if (!direct) {
    return {
      ...n,
      conversationId: conv.id,
      conversationTitle: conv.title ?? n.conversationTitle,
      sourceId: conv.id,
    };
  }
  const who = conv.title;
  const actor =
    who === null
      ? n.actor
      : n.actor
        ? { ...n.actor, displayName: who }
        : { id: conv.id, displayName: who, avatarUrl: null };
  return {
    ...n,
    conversationId: conv.id,
    conversationTitle: null,
    sourceId: conv.id,
    actor,
  };
}

function bindToRealConversations(items: Notification[], convs: RealConv[]): Notification[] {
  const directs = convs.filter((c) => c.type === 'direct');
  const groups = convs.filter((c) => c.type !== 'direct');
  let d = 0;
  let g = 0;
  return items.map((n) => {
    if (!n.conversationId) return n;
    if (n.kind === 'urgent.message' || n.kind === 'chat.direct_message') {
      if (directs.length === 0) return n;
      const conv = directs[d % directs.length]!;
      d += 1;
      return bindItem(n, conv, true);
    }
    if (groups.length === 0) return n;
    const conv = groups[g % groups.length]!;
    g += 1;
    return bindItem(n, conv, false);
  });
}

/** Демо-набор, привязанный к реальным беседам (кэш на сессию). */
async function demoJournal(request: Request): Promise<{
  main: Notification[];
  bulk: Notification[];
}> {
  const convs = await loadRealConversations(request);
  if (convs === null) {
    return { main: demoNotifications, bulk: demoBackgroundBulk };
  }
  boundCache ??= bindToRealConversations(demoNotifications, convs);
  boundBulkCache ??= bindToRealConversations(demoBackgroundBulk, convs);
  return { main: boundCache, bulk: boundBulkCache };
}

function unreadOf(journal: { main: Notification[]; bulk: Notification[] }): Notification[] {
  return journal.main.filter((n) => !readIds.has(n.id));
}

export const notificationsHandlers = [
  http.get('/api/v1/notifications', async ({ request }) => {
    const url = new URL(request.url);
    const filter = url.searchParams.get('filter') ?? 'attention';
    const q = (url.searchParams.get('q') ?? '').toLowerCase();
    const journal = await demoJournal(request);
    let items: Notification[];
    switch (filter) {
      case 'all':
        // История журнала целиком (включая прочитанные) — источник данных
        // карточки просмотра: открытое уведомление ищется и после гашения.
        items = journal.main.concat(journal.bulk);
        break;
      default:
        items = unreadOf(journal);
        if (filter === 'attention') {
          items = items.filter((n) => n.priority !== 'low');
        } else if (filter === 'mentions') {
          items = items.filter((n) => n.kind === 'chat.mention');
        } else if (filter === 'low') {
          items = items
            .concat(journal.bulk)
            .filter((n) => n.priority === 'low' && !readIds.has(n.id));
        }
        break;
    }
    if (q.length > 0) {
      items = items.filter(
        (n) =>
          (n.subjectTitle ?? '').toLowerCase().includes(q) ||
          (n.conversationTitle ?? '').toLowerCase().includes(q) ||
          (n.preview ?? '').toLowerCase().includes(q) ||
          (n.actor?.displayName ?? '').toLowerCase().includes(q),
      );
    }
    const limit = Number(url.searchParams.get('limit') ?? 50);
    const page = items.slice(0, limit);
    return HttpResponse.json({
      items: page,
      nextCursor: items.length > limit ? String(items[limit - 1]!.seq) : null,
      lastSeq: page.length > 0 ? Math.max(...page.map((n) => n.seq)) : 0,
    });
  }),

  http.get('/api/v1/notifications/summary', async ({ request }) => {
    const items = unreadOf(await demoJournal(request));
    const bellItems = items.filter((n) =>
      isNotificationCategoryBellEnabled(
        mockCategories,
        notificationCategoryOf(n.kind, n.sourceType, n.priority),
      ),
    );
    const taskbarItems = items.filter((n) =>
      isNotificationCategoryTaskbarEnabled(
        mockCategories,
        notificationCategoryOf(n.kind, n.sourceType, n.priority),
      ),
    );
    return HttpResponse.json({
      urgent: bellItems.filter((n) => n.priority === 'urgent').length,
      high: bellItems.filter((n) => n.priority === 'high').length,
      medium: bellItems.filter((n) => n.priority === 'medium').length,
      low: bellItems.filter((n) => n.priority === 'low').length + demoBackgroundBulk.length,
      attention: bellItems.filter((n) => n.priority !== 'low').length,
      mentions: bellItems.filter((n) => n.kind === 'chat.mention').length,
      tasks: bellItems.filter((n) => notificationCategoryOf(n.kind, n.sourceType) === 'tasks')
        .length,
      taskChats: bellItems.filter((n) => n.kind === 'chat.task_message').length,
      taskbar: {
        urgent: taskbarItems.filter((n) => n.priority === 'urgent').length,
        important: taskbarItems.filter((n) => n.priority === 'high').length,
        normal: taskbarItems.filter((n) => n.priority === 'medium').length,
        quiet: taskbarItems.filter((n) => n.priority === 'low').length,
      },
    });
  }),

  http.get('/api/v1/notifications/settings', () =>
    HttpResponse.json({
      dndEnabled: true,
      dndStart: '22:00',
      dndEnd: '08:00',
      pauseUntil: null,
      categories: mockCategories,
      soundEnabled: true,
      soundPreset: 'nodus',
      customSound: null,
    }),
  ),

  http.patch('/api/v1/notifications/settings', async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    if (body.categories !== undefined) {
      mockCategories = mergeNotificationCategories(body.categories, mockCategories);
    }
    return HttpResponse.json({
      dndEnabled: (body.dndEnabled as boolean) ?? true,
      dndStart: (body.dndStart as string) ?? '22:00',
      dndEnd: (body.dndEnd as string) ?? '08:00',
      pauseUntil: (body.pauseUntil as string | null) ?? null,
      categories: mockCategories,
      soundEnabled: (body.soundEnabled as boolean) ?? true,
      soundPreset: (body.soundPreset as string) ?? 'nodus',
      customSound: null,
    });
  }),

  http.post('/api/v1/notifications/read-by-source', async ({ request }) => {
    const { sourceId, sourceType } = readNotificationsBySourceBodySchema.parse(
      await request.json(),
    );
    const items = unreadOf(await demoJournal(request)).filter(
      (item) => item.sourceId === sourceId && item.sourceType === sourceType,
    );
    for (const item of items) readIds.add(item.id);
    return HttpResponse.json({ read: items.length });
  }),

  http.post('/api/v1/notifications/:id/read', async ({ params, request }) => {
    const id = params.id as string;
    const journal = await demoJournal(request);
    // #37: низкоприоритетные записи живут в bulk — прочтение обязано их
    // находить, иначе счётчик low и строка зависают навсегда.
    const item = [...journal.main, ...journal.bulk].find((n) => n.id === id);
    // Гашение = уход из непрочитанных фильтров (readIds), как реальный API:
    // раньше менялся только readAt — строка зависала в списке навсегда.
    if (item) {
      item.readAt = new Date().toISOString();
      readIds.add(id);
    }
    return HttpResponse.json(item ?? {});
  }),

  http.get('/api/v1/notifications/:id/deliveries', () => {
    return HttpResponse.json({
      items: [
        { channel: 'ws', attempt: 0, deliveredAt: new Date().toISOString() },
        { channel: 'repeat', attempt: 1, deliveredAt: new Date().toISOString() },
      ],
    });
  }),

  // Web Push (#1283): в мок-режиме выключен по умолчанию (как при WEB_PUSH_ENABLED=false).
  http.get('/api/v1/notifications/push/vapid-key', () => {
    return HttpResponse.json({ enabled: false, publicKey: null });
  }),

  http.get('/api/v1/notifications/push/subscriptions', () => {
    return HttpResponse.json({ items: [] });
  }),

  http.post('/api/v1/notifications/push/subscriptions', () => {
    const now = new Date().toISOString();
    return HttpResponse.json({
      id: '00000000-0000-4000-8000-000000000001',
      userAgent: 'Mock Browser',
      createdAt: now,
      updatedAt: now,
    });
  }),

  http.delete('/api/v1/notifications/push/subscriptions', () => {
    return HttpResponse.json({ deleted: 1 });
  }),

  http.delete('/api/v1/notifications/push/subscriptions/:id', () => {
    return HttpResponse.json({ deleted: 1 });
  }),
];
