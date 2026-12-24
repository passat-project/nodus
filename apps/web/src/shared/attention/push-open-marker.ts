import { markPushOpenInteraction } from './attention-store.js';

/** Одноразовый query-параметр URL при открытии портала кликом по Web Push (#1837). */
export const PUSH_OPEN_QUERY_PARAM = 'nodus_push_open';

/**
 * Потребляет одноразовый маркер перехода по Web Push из адресной строки до
 * инициализации роутера (#1837): удаляет `nodus_push_open=1` через `replaceState`
 * (сохраняя остальные query-параметры, hash и history.state) и фиксирует
 * осознанное открытие из пуша (`markPushOpenInteraction`), чтобы видимые
 * сообщения сразу отметились прочитанными без дополнительного клика.
 */
export function consumePushOpenMarker(loc?: Location, hist?: History): boolean {
  const targetLocation = loc ?? (typeof window !== 'undefined' ? window.location : undefined);
  const targetHistory = hist ?? (typeof window !== 'undefined' ? window.history : undefined);
  if (!targetLocation) return false;
  const params = new URLSearchParams(targetLocation.search);
  if (params.get(PUSH_OPEN_QUERY_PARAM) !== '1') return false;
  params.delete(PUSH_OPEN_QUERY_PARAM);
  const nextSearch = params.toString();
  const cleanUrl = `${targetLocation.pathname}${nextSearch ? `?${nextSearch}` : ''}${targetLocation.hash}`;
  try {
    targetHistory?.replaceState(targetHistory.state, '', cleanUrl);
  } catch {
    // В ограниченных окружениях (jsdom cross-origin) игнорируем отказ replaceState.
  }
  markPushOpenInteraction();
  return true;
}
