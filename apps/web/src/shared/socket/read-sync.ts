import { desktopDismissPopups } from '../desktop/desktop-bridge.js';
import { dismissPwaNotifications } from '../lib/pwa-service-worker.js';
import { registerSessionReset } from '../session-reset.js';
import { notificationMessagesRead } from './notification-bridge.js';

/** Запись водяного знака собственного прочтения беседы (#1624):
 *  `upToSeq` — максимальный прочитанный seq; `readAtMs` — строго серверное
 *  время прочтения (без клиентского `Date.now()` для защиты от clock skew). */
export interface OwnReadWatermark {
  upToSeq: number;
  readAtMs: number;
}

const WATERMARK_LIMIT = 500;
const watermarks = new Map<string, OwnReadWatermark>();

registerSessionReset(() => {
  watermarks.clear();
});

/** Текущий водяной знак собственного прочтения беседы (или undefined). */
export function getOwnReadWatermark(conversationId: string): OwnReadWatermark | undefined {
  return watermarks.get(conversationId);
}

/** Только для тестов: очистка водяных знаков между кейсами. */
export function resetOwnReadWatermarkForTests(): void {
  watermarks.clear();
}

/**
 * Побочные эффекты СВОЕГО прочтения беседы с этого или другого устройства (#771, #1624):
 * - монотонно обновляет `ownReadWatermark` (закрывает гонки `read-before-message`
 *   и `await editAuthor`/`await threadNotifyAllowed`);
 * - гасит веб-тосты, попапы оболочки до `upToSeq` и системные уведомления живого PWA.
 */
export function syncOwnRead(conversationId: string, upToSeq: number, readAtMs?: number): void {
  const prev = watermarks.get(conversationId);
  const nextSeq = Math.max(prev?.upToSeq ?? 0, upToSeq);
  const validReadAt =
    typeof readAtMs === 'number' && Number.isFinite(readAtMs) && readAtMs > 0 ? readAtMs : 0;
  const nextReadAt = Math.max(prev?.readAtMs ?? 0, validReadAt);
  watermarks.delete(conversationId);
  watermarks.set(conversationId, { upToSeq: nextSeq, readAtMs: nextReadAt });
  if (watermarks.size > WATERMARK_LIMIT) {
    const oldest = watermarks.keys().next();
    if (!oldest.done) watermarks.delete(oldest.value);
  }
  notificationMessagesRead({ conversationId, upToSeq });
  void desktopDismissPopups(conversationId, upToSeq);
  dismissPwaNotifications([`chat:${conversationId}`]);
}
