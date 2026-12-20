import { registerSessionReset } from '../session-reset.js';

/**
 * Прогрев фото аватара в memory cache браузера (#1299):
 * после F5 или смены фото картинка начинает загружаться и декодироваться сразу
 * при bootstrap/login, чтобы к моменту первого сообщения в новом чате
 * `Radix AvatarImage` синхронно увидел `image.complete === true` без вспышки инициалов.
 */
const preloadedUrls = new Set<string>();

/** Запускает фоновую загрузку и декодирование картинки аватара (идемпотентно на URL). */
export function preloadAvatarImage(url: string | null | undefined): void {
  if (!url || typeof window === 'undefined' || typeof window.Image !== 'function') return;
  if (preloadedUrls.has(url)) return;
  preloadedUrls.add(url);
  const img = new window.Image();
  img.decoding = 'async';
  img.src = url;
}

/** Сбрасывает кэш прогретых URL (используется при выходе из сессии и в тестах). */
export function resetPreloadedAvatars(): void {
  preloadedUrls.clear();
}

// Сбрасываем кэш аватаров при любом завершении сессии, а не только ручном logout (W16-23).
registerSessionReset(() => {
  resetPreloadedAvatars();
});
