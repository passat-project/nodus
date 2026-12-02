// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StickerPack } from '@nodus/contracts';

import { resetSessionState } from '../session-reset.js';
import {
  clearStickerMediaCache,
  getCachedStickerUrl,
  pruneStickerMediaCache,
  resolveStickerMediaUrl,
  warmStickerMedia,
} from './sticker-media-cache.js';

/** Имитация браузерного Cache API для детерминированных тестов перезагрузки (#1198). */
function createFakeCaches() {
  const buckets = new Map<string, Map<string, Response>>();
  const open = vi.fn(async (name: string) => {
    let store = buckets.get(name);
    if (!store) {
      store = new Map();
      buckets.set(name, store);
    }
    return {
      match: vi.fn(async (key: string | Request) => {
        const url = typeof key === 'string' ? key : key.url;
        return store.get(url)?.clone();
      }),
      put: vi.fn(async (key: string | Request, value: Response) => {
        const url = typeof key === 'string' ? key : key.url;
        store.set(url, value.clone());
      }),
      keys: vi.fn(async () => Array.from(store.keys()).map((url) => ({ url }) as Request)),
      delete: vi.fn(async (key: string | Request) => {
        const url = typeof key === 'string' ? key : key.url;
        return store.delete(url);
      }),
    };
  });
  const del = vi.fn(async (name: string) => buckets.delete(name));
  return { caches: { open, delete: del }, buckets };
}

function makePack(id: string, stickerIds: string[], exp = 1000): StickerPack {
  return {
    id,
    title: `Пак ${id}`,
    scope: 'corporate',
    owned: false,
    installed: false,
    stickers: stickerIds.map((sid) => ({
      id: sid,
      packId: id,
      emojis: ['🙂'],
      url: `/api/v1/files/${sid}/content?exp=${exp}&sig=sig_${exp}`,
      mime: 'image/webp',
      size: 1024,
      width: 512,
      height: 512,
    })),
  };
}

let blobSeq = 0;
let revoked: string[] = [];

beforeEach(() => {
  blobSeq = 0;
  revoked = [];
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:sticker-${++blobSeq}`);
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => {
    revoked.push(url);
  });
});

afterEach(() => {
  clearStickerMediaCache({ purgeDisk: true });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('sticker-media-cache — локальный кэш стикеров по стабильному ID (#1198)', () => {
  it('после перезагрузки и смены exp/sig в URL отдаёт blob из Cache API без сетевого запроса', async () => {
    const fake = createFakeCaches();
    vi.stubGlobal('caches', fake.caches);
    const fetchMock = vi.fn(
      async () => new Response(new Blob(['webp-bytes'], { type: 'image/webp' }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    // 1. Первичная загрузка: идёт в сеть и кладёт в Cache API под стабильным ID.
    const first = await resolveStickerMediaUrl(
      'st-1',
      '/api/v1/files/f1/content?exp=1000&sig=old_sig',
    );
    expect(first).toBe('blob:sticker-1');
    expect(getCachedStickerUrl('st-1')).toBe('blob:sticker-1');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 2. Имитация перезагрузки вкладки: RAM очищена, дисковый Cache API жив.
    clearStickerMediaCache({ purgeDisk: false });
    expect(getCachedStickerUrl('st-1')).toBeNull();
    expect(revoked).toContain('blob:sticker-1');

    // 3. Новая часовая подпись URL: fetch НЕ вызывается, берётся из Cache API!
    const afterReload = await resolveStickerMediaUrl(
      'st-1',
      '/api/v1/files/f1/content?exp=4600&sig=new_sig',
    );
    expect(afterReload).toBe('blob:sticker-2');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('warmStickerMedia прогревает недавние, обложки и удаляет исчезнувшие стикеры (prune)', async () => {
    const fake = createFakeCaches();
    vi.stubGlobal('caches', fake.caches);
    const fetchedUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        fetchedUrls.push(url);
        return new Response(new Blob(['bytes'], { type: 'image/webp' }), { status: 200 });
      }),
    );

    // Положим «мёртвый» стикер, которого нет в новых паках.
    await resolveStickerMediaUrl('st-deleted', '/api/v1/files/old/content?exp=1&sig=s');
    expect(getCachedStickerUrl('st-deleted')).not.toBeNull();

    await warmStickerMedia([makePack('p1', ['st-a', 'st-b']), makePack('p2', ['st-c'])], ['st-b']);

    expect(getCachedStickerUrl('st-deleted')).toBeNull();
    expect(getCachedStickerUrl('st-a')).not.toBeNull();
    expect(getCachedStickerUrl('st-b')).not.toBeNull();
    expect(getCachedStickerUrl('st-c')).not.toBeNull();
    // Приоритет: недавний st-b запрошен раньше обычного st-a/st-c.
    expect(fetchedUrls[1]).toContain('/st-b/');
    // На диске удалённого стикера больше нет.
    const cache = await fake.caches.open('nodus-sticker-media-v1');
    const keys = await cache.keys();
    expect(keys.some((k) => k.url.includes('st-deleted'))).toBe(false);
  });

  it('сброс сессии (logout) очищает и RAM, и дисковый Cache API', async () => {
    const fake = createFakeCaches();
    vi.stubGlobal('caches', fake.caches);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(new Blob(['bytes']), { status: 200 })),
    );

    await resolveStickerMediaUrl('st-private', '/api/v1/files/p/content?exp=1&sig=s');
    expect(getCachedStickerUrl('st-private')).not.toBeNull();

    resetSessionState('user-1');

    expect(getCachedStickerUrl('st-private')).toBeNull();
    expect(fake.caches.delete).toHaveBeenCalledWith('nodus-sticker-media-v1');
  });

  it('logout во время prune внутри warmStickerMedia отменяет прогрев и не пишет чужие стикеры', async () => {
    let releaseKeys: (() => void) | null = null;
    const keysGate = new Promise<void>((resolve) => {
      releaseKeys = resolve;
    });
    const fake = createFakeCaches();
    const baseOpen = fake.caches.open;
    fake.caches.open = vi.fn(async (name: string) => {
      const store = await baseOpen(name);
      const origKeys = store.keys;
      store.keys = vi.fn(async () => {
        await keysGate;
        return origKeys();
      });
      return store;
    });
    vi.stubGlobal('caches', fake.caches);
    const fetchMock = vi.fn(async () => new Response(new Blob(['bytes']), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const warming = warmStickerMedia([makePack('p1', ['st-leak'])]);
    // Пока prune ждёт cache.keys(), пользователь выходит из аккаунта.
    resetSessionState('user-prev');
    releaseKeys!();
    await warming;

    expect(fetchMock).not.toHaveBeenCalled();
    expect(getCachedStickerUrl('st-leak')).toBeNull();
  });

  it('при недоступном Cache API или сетевой ошибке тихо откатывается на remoteUrl', async () => {
    vi.stubGlobal('caches', undefined);
    await expect(resolveStickerMediaUrl('st-x', '/fallback.webp')).resolves.toBe('/fallback.webp');
    await expect(pruneStickerMediaCache(new Set())).resolves.toBeUndefined();

    const fake = createFakeCaches();
    vi.stubGlobal('caches', fake.caches);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 500 })),
    );
    await expect(resolveStickerMediaUrl('st-err', '/err.webp')).resolves.toBe('/err.webp');
  });
});
