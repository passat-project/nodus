import { CHAT_EVENTS } from '@nodus/contracts';

import { lettersKeys } from '../api/letters-keys.js';
import { chatKeys } from '../chat/chat-keys.js';
import { favoriteKeys } from '../chat/favorites-api.js';
import { stickerKeys } from '../chat/sticker-api.js';
import { vaultKeys } from '../chat/vault-api.js';
import { notificationsKeys } from '../notifications-keys.js';
import type { EchoAwareBatcher } from './echo-batcher.js';

/**
 * Обрабатывает вспомогательные события избранного, стикеров и журнала уведомлений (#1431).
 * Вынесено из `socket-invalidation.ts` для соблюдения лимита строк I5.
 * Возвращает `true`, если событие обработано.
 */
export function dispatchChatMetaInvalidation(
  batcher: EchoAwareBatcher,
  eventType: string,
  payload: Record<string, unknown>,
): boolean {
  switch (eventType) {
    case 'chat.favorite_added':
      // Личное состояние (#171) + активность: новая звезда поднимает «Избранное» в списке бесед (#215).
      batcher.push(favoriteKeys.all, 'feed');
      batcher.push(chatKeys.conversations(), 'list');
      return true;
    case 'chat.favorite_removed':
    case 'chat.favorite_updated':
      batcher.push(favoriteKeys.all, 'feed');
      return true;
    case 'chat.sticker_pack_created':
    case 'chat.sticker_pack_updated':
    case 'chat.sticker_pack_deleted':
    case 'chat.sticker_added':
    case 'chat.sticker_removed':
    case 'chat.sticker_pack_installed':
    case 'chat.sticker_pack_uninstalled':
      batcher.push(stickerKeys.packs(), 'feed');
      if (typeof payload.packId === 'string') {
        batcher.push(stickerKeys.pack(payload.packId), 'feed');
      }
      return true;
    case 'notification.dispatch_requested': {
      batcher.push(notificationsKeys.all, 'feed');
      const snapshot = payload.snapshot as { kind?: unknown; sourceId?: unknown } | undefined;
      if (snapshot?.kind === 'letter.arrived') {
        batcher.push(lettersKeys.lists(), 'feed');
        if (typeof snapshot.sourceId === 'string') {
          batcher.push(lettersKeys.detail(snapshot.sourceId), 'feed');
        }
      }
      return true;
    }
    case 'notification.read':
      batcher.push(notificationsKeys.all, 'feed');
      return true;
    case CHAT_EVENTS.ATTACHMENTS_PURGED: {
      // Файл удалён администратором хранилища (#1238): лента, витрина и избранное
      // беседы перечитываются, чтобы показать заглушку «Файл удалён администратором».
      const conversationId =
        typeof payload.conversationId === 'string' ? payload.conversationId : null;
      if (conversationId) {
        batcher.push(chatKeys.messages(conversationId), 'feed');
        batcher.push(vaultKeys.counts(conversationId), 'feed');
        batcher.push([...vaultKeys.all, 'list', conversationId], 'feed');
      }
      batcher.push(favoriteKeys.all, 'feed');
      if (Array.isArray(payload.fileIds)) {
        for (const id of payload.fileIds) {
          if (typeof id === 'string') batcher.push(['files', id], 'feed');
        }
      }
      return true;
    }
    default:
      return false;
  }
}
