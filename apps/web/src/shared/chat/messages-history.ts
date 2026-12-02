import type { QueryClient } from '@tanstack/react-query';
import { PAGINATION_MAX_LIMIT, type ChatMessage, type Paginated } from '@nodus/contracts';

import { api } from '../api-client.js';
import { chatKeys } from './chat-keys.js';
import type { HistoryPage } from './feed-merge.js';

/**
 * Догрузка истории сообщений (#307): страница старее границы кэша (курсор =
 * nextCursor текущей страницы — серверная граница «самое старое загруженное»)
 * преппендится в ТОТ ЖЕ плоский кэш, форма не меняется. Бэк полностью готов
 * (beforeSeq, ASC, трэды — корень только на первой странице). Первое окно —
 * limit=100 (chat-queries.ts), дальше при прокрутке вверх — по 50, при
 * пакетном бэкфилле для прыжка по реплею (`ensureHistoryUntil`) — по 100
 * с единственным обновлением кэша (лента не дёргается на промежуточных шагах).
 */

/** Размер страницы обычной догрузки при прокрутке вверх. */
const OLDER_PAGE_LIMIT = 50;

/** Полёты в работе (дедуп по ключу): sentinel и jump-backfill не соревнуются. */
const inflight = new Map<string, Promise<boolean>>();

function historyKey(conversationId: string, threadRootId: string | null): readonly unknown[] {
  return threadRootId
    ? chatKeys.thread(conversationId, threadRootId)
    : chatKeys.messages(conversationId);
}

/** Есть ли в кэше граница истории (nextCursor !== null). */
export function hasOlderMessages(
  queryClient: QueryClient,
  conversationId: string,
  threadRootId: string | null = null,
): boolean {
  const data = queryClient.getQueryData<Paginated<ChatMessage>>(
    historyKey(conversationId, threadRootId),
  );
  return (data?.nextCursor ?? null) !== null;
}

/** Порядок сообщений в плоском кэше: оптимистичные в полёте (`seq === 0`)
 *  всегда остаются в хвосте после всех подтверждённых (`seq > 0`). */
const seqOrder = (m: ChatMessage): number => (m.seq === 0 ? Number.POSITIVE_INFINITY : m.seq);

/** Самый старый подтверждённый ответ/сообщение в кэше: в треде корень идёт
 *  первым с seq старше всех ответов (#1089), поэтому его исключаем из расчёта
 *  границы догрузки — иначе первая догрузка (nextCursor !== null) даёт
 *  `olderArrived = false` и залипает на старом курсоре. */
function oldestConfirmedSeq(
  items: readonly ChatMessage[],
  threadRootId: string | null,
): number | undefined {
  return items.find((m) => m.seq > 0 && m.id !== threadRootId)?.seq;
}

/** Преппендить собранные страницы (от самой старой к самой новой) в плоский
 *  кэш одним обновлением, сохранив все свежепришедшие по WS сообщения и
 *  удержав корень треда первым блоком (возрастающий порядок seq, #1089). */
function prependPages(
  queryClient: QueryClient,
  key: readonly unknown[],
  incoming: readonly ChatMessage[],
  nextCursor: string | null,
  threadRootId: string | null,
): boolean {
  let progressed = false;
  queryClient.setQueryData<HistoryPage>(key, (old) => {
    if (!old) return { items: [...incoming], nextCursor };
    const known = new Set(old.items.map((m) => m.id));
    const fresh = incoming.filter((m) => !known.has(m.id) && m.id !== threadRootId);
    progressed = fresh.length > 0;
    const oldestLoaded = oldestConfirmedSeq(incoming, threadRootId);
    const prevOldest = old.oldestLoadedSeq ?? oldestConfirmedSeq(old.items, threadRootId);
    const marker =
      oldestLoaded !== undefined
        ? Math.min(old.oldestLoadedSeq ?? Number.POSITIVE_INFINITY, oldestLoaded)
        : old.oldestLoadedSeq;
    // Курсор движется строго к началу истории: при параллельном завершении
    // медленного `ensureOlderPage` после глубокого `ensureHistoryUntil` уже
    // достигнутый `null` или более старый курсор не откатываются назад.
    const olderArrived =
      oldestLoaded !== undefined && (prevOldest === undefined || oldestLoaded < prevOldest);
    const resolvedCursor =
      old.nextCursor === null
        ? null
        : nextCursor === null || olderArrived || incoming.length === 0
          ? nextCursor
          : old.nextCursor;
    const root = threadRootId ? old.items.find((m) => m.id === threadRootId) : undefined;
    const oldBody = root ? old.items.filter((m) => m.id !== root.id) : old.items;
    const mergedBody =
      fresh.length === 0
        ? oldBody
        : olderArrived || prevOldest === undefined
          ? [...fresh, ...oldBody]
          : [...fresh, ...oldBody].sort((a, b) => seqOrder(a) - seqOrder(b));
    const mergedItems = root ? [root, ...mergedBody] : mergedBody;
    return {
      items: mergedItems,
      nextCursor: resolvedCursor,
      ...(marker !== undefined && Number.isFinite(marker) ? { oldestLoadedSeq: marker } : {}),
    };
  });
  return progressed;
}

/**
 * Загрузить следующую страницу истории и преппендить её в кэш. Повторные
 * вызовы по одному ключу — один общий полёт. true — страница ДАЛА прогресс
 * (в кэше появились новые записи). false — грузить нечего (границы нет / кэш
 * не готов / сеть отказала / страница пуста).
 */
export function ensureOlderPage(
  queryClient: QueryClient,
  conversationId: string,
  threadRootId: string | null = null,
  limit = OLDER_PAGE_LIMIT,
): Promise<boolean> {
  const key = historyKey(conversationId, threadRootId);
  const existing = inflight.get(key.join('\u0000'));
  if (existing) return existing;
  const run = (async (): Promise<boolean> => {
    const current = queryClient.getQueryData<Paginated<ChatMessage>>(key);
    if (!current || !current.nextCursor) return false;
    const params = new URLSearchParams({
      limit: String(Math.min(limit, PAGINATION_MAX_LIMIT)),
      cursor: current.nextCursor,
    });
    if (threadRootId) params.set('threadRootId', threadRootId);
    let page: Paginated<ChatMessage>;
    try {
      page = await api<Paginated<ChatMessage>>(
        `/chat/conversations/${conversationId}/messages?${params.toString()}`,
      );
    } catch {
      return false;
    }
    return prependPages(queryClient, key, page.items, page.nextCursor, threadRootId);
  })();
  inflight.set(key.join('\u0000'), run);
  void run.finally(() => inflight.delete(key.join('\u0000')));
  return run;
}

/**
 * Тихий пакетный бэкфилл до целевого сообщения (прыжок по цитате/закрепу/поиску):
 * загружает страницы по `PAGINATION_MAX_LIMIT` (100) в память БЕЗ промежуточных
 * обновлений кэша и перерисовок ленты, затем вливает всё ОДНИМ `setQueryData`.
 * Пока идёт загрузка, экран стоит неподвижно; после вливания сразу стартует
 * единый плавный Telegram-перелёт. true — цель оказалась в кэше; false —
 * история исчерпана, предел страниц достигнут или сеть отказала.
 */
export function ensureHistoryUntil(
  queryClient: QueryClient,
  conversationId: string,
  threadRootId: string | null,
  targetMessageId: string,
  maxPages = 20,
): Promise<boolean> {
  const key = historyKey(conversationId, threadRootId);
  const lockKey = `until:${key.join('\u0000')}:${targetMessageId}`;
  const existing = inflight.get(lockKey);
  if (existing) return existing;
  const run = (async (): Promise<boolean> => {
    const current = queryClient.getQueryData<Paginated<ChatMessage>>(key);
    if (!current) return false;
    if (current.items.some((m) => m.id === targetMessageId)) return true;
    let cursor = current.nextCursor;
    const collectedPages: ChatMessage[][] = [];
    let found = false;
    let lastCursor = cursor;
    for (let step = 0; step < maxPages && cursor !== null; step += 1) {
      const params = new URLSearchParams({
        limit: String(PAGINATION_MAX_LIMIT),
        cursor,
      });
      if (threadRootId) params.set('threadRootId', threadRootId);
      let page: Paginated<ChatMessage>;
      try {
        page = await api<Paginated<ChatMessage>>(
          `/chat/conversations/${conversationId}/messages?${params.toString()}`,
        );
      } catch {
        break;
      }
      lastCursor = page.nextCursor;
      if (page.items.length === 0) break;
      collectedPages.push(page.items);
      if (page.items.some((m) => m.id === targetMessageId)) {
        found = true;
        break;
      }
      if (page.nextCursor === cursor) break;
      cursor = page.nextCursor;
    }
    if (collectedPages.length > 0) {
      // Страницы собирались от более новых к более старым — разворачиваем,
      // чтобы итоговый массив шёл строго по возрастанию seq (ASC).
      const merged: ChatMessage[] = [];
      for (let i = collectedPages.length - 1; i >= 0; i -= 1) {
        merged.push(...collectedPages[i]!);
      }
      prependPages(queryClient, key, merged, lastCursor, threadRootId);
    } else if (lastCursor !== current.nextCursor) {
      prependPages(queryClient, key, [], lastCursor, threadRootId);
    }
    return found;
  })();
  inflight.set(lockKey, run);
  void run.finally(() => inflight.delete(lockKey));
  return run;
}
