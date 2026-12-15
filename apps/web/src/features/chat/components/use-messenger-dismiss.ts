import { useEffect, type RefObject } from 'react';

import { subscribeShellHide } from '../../../shared/attention/attention-store.js';
import { isModalLayerOpen } from '../../../shared/attention/modal-layers.js';
import {
  consumeEscape,
  hasOpenPopperLayer,
  isEscapePassthrough,
} from '../../../shared/lib/overlay-layers.js';

/**
 * Сброс открытого чата/треда в Мессенджере (модель Telegram Desktop, #1569):
 * 1) При закрытии окна десктоп-оболочки крестиком `[×]` (`subscribeShellHide`):
 *    - в активном мессенджере (`!dormant`) открытая беседа и тред сбрасываются;
 *    - в спящем мессенджере под чужой карточкой (`dormant`) закрывается только
 *      открытый тред — верхнюю карточку задачи/письма/проекта не трогаем.
 * 2) На маршрутной странице `/chat` (вне `SliderPanel`) на вкладке «Чаты» клавиша
 *    `Escape` закрывает активный чат, если нет фокуса в текстовом поле поиска,
 *    поповеров, модалок, диалогов и боковых панелей («один Escape = один слой»).
 *    Внутри `SliderPanel` (`MessengerEntry`) клавишу `Escape` ведёт сам слайдер.
 */
export function useMessengerDismiss({
  containerRef,
  tab,
  conversationId,
  threadRootId,
  onBackToList,
  onCloseThread,
  dormant = false,
}: {
  containerRef: RefObject<HTMLElement | null>;
  tab: string;
  conversationId?: string;
  threadRootId: string | null;
  onBackToList?: () => void;
  onCloseThread?: () => void;
  /** Истина, если карточка мессенджера в стеке `?cards=` перекрыта другой карточкой. */
  dormant?: boolean;
}): void {
  useEffect(() => {
    if (!conversationId && !threadRootId) return;
    if (dormant) {
      if (!threadRootId || !onCloseThread) return;
      return subscribeShellHide(() => onCloseThread());
    }
    if (!onBackToList) return;
    return subscribeShellHide(() => onBackToList());
  }, [conversationId, threadRootId, dormant, onBackToList, onCloseThread]);

  useEffect(() => {
    if (dormant || tab !== 'chats' || !conversationId || threadRootId || !onBackToList) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (event.defaultPrevented && !isEscapePassthrough(event)) return;
      if (hasOpenPopperLayer() || isModalLayerOpen()) return;
      // Внутри полноэкранного `SliderPanel` (`MessengerEntry`) клавишу Escape
      // ведёт сам слайдер — дублирование закрыло бы сразу две карточки стека.
      if (containerRef.current?.closest('[role="dialog"]') !== null) return;
      // При вводе текста в поиске чатов/участников Escape не закрывает беседу.
      const target = event.target as HTMLElement | null;
      if (target?.closest?.('input, textarea, select')) return;
      // Если поверх мессенджера открыта карточка слайдера/модалка — Escape принадлежит ей.
      if (document.querySelectorAll('[role="dialog"]').length > 0) return;
      // Открытая боковая панель «О чате»/«Участники»/«Поиск» или окно «Избранного»
      // снимаются своим первым Escape раньше закрытия самой беседы.
      if (
        containerRef.current?.querySelector(
          '[data-chat-side-panel-open="true"], [data-notes-source-open="true"]',
        )
      ) {
        return;
      }
      event.preventDefault();
      consumeEscape(event);
      onBackToList();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [containerRef, dormant, tab, conversationId, threadRootId, onBackToList]);
}
