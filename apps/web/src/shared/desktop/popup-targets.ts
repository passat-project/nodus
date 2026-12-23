import type { ConversationListItem } from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { registerSessionReset } from '../session-reset.js';

/**
 * Реестр целей показанных попапов беседы (#1077, #1078, W15-10): событие ответа
 * из попапа (`popup-reply`) несёт только id попапа, беседу и текст — корень
 * треда и seq сообщения мини-UI и Rust обратно не возвращают. Веб помнит цель
 * сам в момент показа, привязывая её к `userId` текущей сессии; при выходе или
 * смене аккаунта (`registerSessionReset`) реестр полностью очищается.
 */
export interface PopupTarget {
  /** Владелец сессии, для которой был показан попап (защита от кросс-сессионного ответа). */
  userId?: string;
  conversationId: string;
  /** Тип беседы на момент показа (для корректной маршрутизации в тред канала при холодном кэше, #1677). */
  conversationType?: ConversationListItem['type'] | null;
  /** Тред сообщения попапа: ответ в обсуждении; null — корневое сообщение. */
  threadRootId: string | null;
  /** Сообщение-причина попапа (у правки — без префикса `edit:`). */
  messageId: string | null;
  /** seq сообщения-причины; null — неизвестен (попапы из журнала). */
  seq: number | null;
}

const LIMIT = 200;
const targets = new Map<string, PopupTarget>();

/** Запомнить цель попапа (строго fail-closed: без `userId` текущей сессии цель не сохраняется). */
export function rememberPopupTarget(popupId: string, target: PopupTarget): void {
  const userId = target.userId ?? useAuthStore.getState().user?.id;
  if (!userId) return;
  targets.delete(popupId);
  targets.set(popupId, { ...target, userId });
  if (targets.size > LIMIT) {
    const oldest = targets.keys().next();
    if (!oldest.done) targets.delete(oldest.value);
  }
}

/** Цель попапа (одноразово: попап после ответа закрывается; без активной сессии или чужой `userId` отбрасывается). */
export function takePopupTarget(popupId: string): PopupTarget | undefined {
  const target = targets.get(popupId);
  targets.delete(popupId);
  if (!target) return undefined;
  const currentUserId = useAuthStore.getState().user?.id ?? null;
  if (currentUserId === null || !target.userId || target.userId !== currentUserId) {
    return undefined;
  }
  return target;
}

/** Только для тестов: чистый реестр между кейсами. */
export function resetPopupTargets(): void {
  targets.clear();
}

registerSessionReset(() => {
  targets.clear();
});
