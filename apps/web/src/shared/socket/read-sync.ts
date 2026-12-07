import { desktopDismissPopups } from '../desktop/desktop-bridge.js';
import { notificationMessagesRead } from './notification-bridge.js';

/**
 * Побочные эффекты СВОЕГО прочтения беседы с другого устройства (#771):
 * погасить тосты уведомлений и попапы оболочки до watermark. Более новое
 * непрочитанное не трогаем — фильтр по `messageSeq`/`upToSeq` внутри.
 */
export function syncOwnRead(conversationId: string, upToSeq: number): void {
  notificationMessagesRead({ conversationId, upToSeq });
  void desktopDismissPopups(conversationId, upToSeq);
}
