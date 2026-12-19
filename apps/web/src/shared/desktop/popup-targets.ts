import type { ConversationListItem } from '@nodus/contracts';

/**
 * Реестр целей показанных попапов беседы (#1077, #1078): событие ответа из
 * попапа (`popup-reply`) несёт только id попапа, беседу и текст — корень
 * треда и seq сообщения мини-UI и Rust обратно не возвращают (расширение
 * события = новый выпуск оболочки у всех). Веб помнит цель сам в момент
 * показа: ответ уходит туда же, куда ответ из интерфейса, и гасит
 * непрочитанность до сообщения, на которое ответили.
 *
 * Память — только на жизнь страницы и с потолком: попап живёт секунды или
 * до реакции; промах (перезагрузка между показом и ответом) закрывает
 * lookup сообщения по id в `popup-reply.ts`.
 */
export interface PopupTarget {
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

/** Запомнить цель попапа (повторный показ того же id — свежая запись). */
export function rememberPopupTarget(popupId: string, target: PopupTarget): void {
  targets.delete(popupId);
  targets.set(popupId, target);
  if (targets.size > LIMIT) {
    const oldest = targets.keys().next();
    if (!oldest.done) targets.delete(oldest.value);
  }
}

/** Цель попапа (одноразово: попап после ответа закрывается). */
export function takePopupTarget(popupId: string): PopupTarget | undefined {
  const target = targets.get(popupId);
  targets.delete(popupId);
  return target;
}

/** Только для тестов: чистый реестр между кейсами. */
export function resetPopupTargets(): void {
  targets.clear();
}
