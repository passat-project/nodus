import { PHOTO_BACKDROPS, PHOTO_BACKDROP_IDS, type PhotoBackdropId } from '../lib/portal-themes.js';

/**
 * Каталог персональных фонов мессенджера Nodus:
 * - `'default'` — штатный фирменный фон зоны чата с SVG-иконками Nodus (ADR-0040);
 * - 10 размытых HD-пейзажей природы (общие ассеты `/themes/*.webp`, Pexels License);
 * - `'custom'` — собственное фото пользователя (сжимается локально до ≤ 400 КБ).
 */

/** Максимальный размер Data URL пользовательского фона в символах (~400 КБ, безопасно для localStorage). */
export const MAX_CUSTOM_WALLPAPER_DATA_URL_LEN = 400_000;

/**
 * Строгая линейная (без ReDoS) проверка безопасного растрового Data URL:
 * разрешает только base64-кодированные `image/webp`, `image/jpeg` и `image/png`,
 * исключая `image/svg+xml` и любые спецсимволы CSS `url(...)`-инъекций (`"`, `)`, `\`, пробелы).
 */
const SAFE_CUSTOM_WALLPAPER_RE = /^data:image\/(?:webp|jpeg|png);base64,[A-Za-z0-9+/=]+$/;

/** Проверяет, что строка является безопасным растровым Data URL допустимого размера. */
export function isSafeCustomWallpaperUrl(value: string): boolean {
  return value.length <= MAX_CUSTOM_WALLPAPER_DATA_URL_LEN && SAFE_CUSTOM_WALLPAPER_RE.test(value);
}

/** Все допустимые идентификаторы фона мессенджера. */
export const CHAT_WALLPAPER_IDS = ['default', ...PHOTO_BACKDROP_IDS, 'custom'] as const;

export type ChatWallpaperId = (typeof CHAT_WALLPAPER_IDS)[number];

const PHOTO_MAP = new Map<string, (typeof PHOTO_BACKDROPS)[number]>(
  PHOTO_BACKDROPS.map((item) => [item.id, item]),
);

/** Вычисленные параметры применения фона зоны чата к `document.documentElement`. */
export interface ResolvedChatWallpaper {
  kind: 'default' | 'photo';
  photoUrl?: string;
}

/** Определяет итоговый вид и URL картинки фона чата для выбранного ID. */
export function resolveChatWallpaper(
  wallpaperId: ChatWallpaperId,
  customPhotoUrl: string | null,
): ResolvedChatWallpaper {
  if (wallpaperId === 'custom' && customPhotoUrl && isSafeCustomWallpaperUrl(customPhotoUrl)) {
    return { kind: 'photo', photoUrl: customPhotoUrl };
  }
  const photo = PHOTO_MAP.get(wallpaperId);
  if (photo) {
    return { kind: 'photo', photoUrl: photo.imageUrl };
  }
  return { kind: 'default' };
}

export { PHOTO_BACKDROPS };
export type { PhotoBackdropId };
