import type { Sticker, StickerPack } from '@nodus/contracts';

import { registerSessionReset } from '../session-reset.js';

/**
 * Локальный кэш медиафайлов стикеров (#1198, модель Telegram):
 *
 * Почему одного HTTP-кэша недостаточно: подписанный URL файла меняет `exp/sig`
 * каждый часовой бакет (`EXP_BUCKET_SECONDS = 3600`), сбрасывая браузерный
 * кэш, а `<video src="…webm">` после перезагрузки почти всегда перекачивает
 * ролик заново.
 *
 * Решение: храним байты стикера в постоянном `Cache API` по СТАБИЛЬНОМУ ключу
 * `sticker.id` (стикеры иммутабельны: файл не меняется, меняется только состав
 * пака), а в памяти вкладки держим готовые `blob:` URL. После перезагрузки
 * прогрев при входе в мессенджер поднимает `blob:` URL с диска за десятки мс
 * без сетевых запросов — вкладка стикеров открывается мгновенно.
 *
 * При выходе/смене пользователя (`registerSessionReset`) кэш памяти и диска
 * полностью очищается, чтобы личные паки не оставались другому сотруднику.
 */

const CACHE_NAME = 'nodus-sticker-media-v1';
const CACHE_KEY_PREFIX = '/__nodus-sticker-cache__/';
/** Первый эшелон прогрева (недавние + обложки + первый экран): быстрее к клику. */
const PRIORITY_CONCURRENCY = 4;
/** Фоновый догрев остальных стикеров: не забивает сетевой пул чата. */
const BACKGROUND_CONCURRENCY = 2;
/** Потолок прогреваемых стикеров в фоне: защищает от раздувания RAM/диска. */
const MAX_WARM_STICKERS = 160;
const FIRST_SCREEN_COUNT = 24;

const blobUrls = new Map<string, string>();
const inFlight = new Map<string, Promise<string | null>>();
/** Поколение кэша: отсекает запись в очищенный кэш от запросов прежней сессии. */
let generation = 0;

function cacheOrigin(): string {
  if (
    typeof window !== 'undefined' &&
    window.location?.origin &&
    window.location.origin !== 'null'
  ) {
    return window.location.origin;
  }
  return 'https://sticker.cache.local';
}

function cacheKeyUrl(stickerId: string): string {
  return `${cacheOrigin()}${CACHE_KEY_PREFIX}${encodeURIComponent(stickerId)}`;
}

function extractStickerIdFromKey(url: string): string | null {
  const idx = url.indexOf(CACHE_KEY_PREFIX);
  if (idx === -1) return null;
  try {
    return decodeURIComponent(url.slice(idx + CACHE_KEY_PREFIX.length));
  } catch {
    return null;
  }
}

function canUsePersistentCache(): boolean {
  return (
    typeof caches !== 'undefined' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function'
  );
}

async function openStickerCache(): Promise<Cache | null> {
  if (!canUsePersistentCache()) return null;
  try {
    return await caches.open(CACHE_NAME);
  } catch {
    return null;
  }
}

/** Синхронный доступ к готовому `blob:` URL из RAM (0 мс для первого кадра). */
export function getCachedStickerUrl(stickerId: string): string | null {
  return blobUrls.get(stickerId) ?? null;
}

/**
 * Возвращает `blob:` URL стикера из RAM / Cache API (или скачивает один раз и
 * сохраняет в Cache API по стабильному `stickerId`). При недоступности Cache API
 * или ошибке сети безопасно отдаёт исходный `remoteUrl`.
 */
export async function resolveStickerMediaUrl(
  stickerId: string,
  remoteUrl: string,
): Promise<string> {
  const existing = blobUrls.get(stickerId);
  if (existing) return existing;
  if (!canUsePersistentCache()) return remoteUrl;

  const pending = inFlight.get(stickerId);
  if (pending) return (await pending) ?? remoteUrl;

  const gen = generation;
  const task = (async (): Promise<string | null> => {
    const cache = await openStickerCache();
    if (!cache || gen !== generation) return null;
    const key = cacheKeyUrl(stickerId);
    try {
      let response = await cache.match(key);
      if (!response) {
        const fetched = await fetch(remoteUrl, { credentials: 'same-origin' });
        if (!fetched.ok || gen !== generation) return null;
        try {
          await cache.put(key, fetched.clone());
        } catch {
          /* Квота хранилища или ограничение среды — всё равно отдадим blob этой сессии */
        }
        response = fetched;
      }
      const blob = await response.blob();
      if (gen !== generation) return null;
      const objectUrl = URL.createObjectURL(blob);
      const prev = blobUrls.get(stickerId);
      if (prev && prev !== objectUrl && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(prev);
      }
      blobUrls.set(stickerId, objectUrl);
      return objectUrl;
    } catch {
      return null;
    }
  })();

  inFlight.set(stickerId, task);
  try {
    return (await task) ?? remoteUrl;
  } finally {
    if (inFlight.get(stickerId) === task) inFlight.delete(stickerId);
  }
}

async function runPool<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      const item = items[idx];
      if (item !== undefined) await worker(item);
    }
  });
  await Promise.all(runners);
}

/** Удаляет из RAM и Cache API стикеры, которых больше нет в актуальных паках. */
export async function pruneStickerMediaCache(aliveIds: ReadonlySet<string>): Promise<void> {
  for (const [id, objectUrl] of blobUrls) {
    if (!aliveIds.has(id)) {
      if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(objectUrl);
      blobUrls.delete(id);
    }
  }
  const cache = await openStickerCache();
  if (!cache) return;
  try {
    const requests = await cache.keys();
    await Promise.all(
      requests.map((req) => {
        const id = extractStickerIdFromKey(req.url);
        if (id !== null && !aliveIds.has(id)) return cache.delete(req);
        return Promise.resolve(false);
      }),
    );
  } catch {
    /* Безопасный пропуск, если Cache API недоступен на очистке */
  }
}

/**
 * Фоновый прогрев стикеров после получения паков (#1198):
 * 1) вычищает удалённые стикеры из кэша;
 * 2) первым эшелоном прогревает недавние + обложки паков + первые ячейки;
 * 3) вторым эшелоном догревает остальные стикеры с низким параллелизмом.
 */
export async function warmStickerMedia(
  packs: readonly StickerPack[],
  recentIds: readonly string[] = [],
): Promise<void> {
  if (!canUsePersistentCache()) return;
  // Захватываем поколение ДО любых await (в т.ч. pruneStickerMediaCache), чтобы
  // logout/смена аккаунта в полёте гарантированно прервали запись чужих паков.
  const gen = generation;
  const byId = new Map<string, Sticker>();
  const orderedStickers: Sticker[] = [];
  for (const pack of packs) {
    for (const sticker of pack.stickers) {
      if (!byId.has(sticker.id)) {
        byId.set(sticker.id, sticker);
        orderedStickers.push(sticker);
      }
    }
  }
  await pruneStickerMediaCache(new Set(byId.keys()));
  if (gen !== generation) return;

  const priority: Sticker[] = [];
  const queued = new Set<string>();
  const enqueuePriority = (sticker: Sticker | undefined) => {
    if (!sticker || queued.has(sticker.id)) return;
    queued.add(sticker.id);
    priority.push(sticker);
  };

  for (const id of recentIds) enqueuePriority(byId.get(id));
  for (const pack of packs) enqueuePriority(pack.stickers[0]);
  for (const sticker of orderedStickers.slice(0, FIRST_SCREEN_COUNT)) enqueuePriority(sticker);

  const rest = orderedStickers
    .filter((sticker) => !queued.has(sticker.id))
    .slice(0, Math.max(0, MAX_WARM_STICKERS - priority.length));

  await runPool(priority, PRIORITY_CONCURRENCY, async (sticker) => {
    if (gen !== generation) return;
    await resolveStickerMediaUrl(sticker.id, sticker.url);
  });
  if (gen !== generation || rest.length === 0) return;
  await runPool(rest, BACKGROUND_CONCURRENCY, async (sticker) => {
    if (gen !== generation) return;
    await resolveStickerMediaUrl(sticker.id, sticker.url);
  });
}

/** Сброс RAM-реестра `blob:` URL (и опционально дискового Cache API при logout). */
export function clearStickerMediaCache(options?: { purgeDisk?: boolean }): void {
  generation += 1;
  for (const objectUrl of blobUrls.values()) {
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(objectUrl);
    }
  }
  blobUrls.clear();
  inFlight.clear();
  if (options?.purgeDisk && typeof caches !== 'undefined') {
    void caches.delete(CACHE_NAME).catch(() => undefined);
  }
}

// При выходе или смене аккаунта личные стикер-паки очищаются с диска и из RAM.
registerSessionReset(() => clearStickerMediaCache({ purgeDisk: true }));
