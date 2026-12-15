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
 * 1) При закрытии окна десктоп-оболочки крестиком `[×]` (`subscribeShellHide`)
 *    открытая беседа и тред сбрасываются, чтобы повторное открытие окна не
 *    прочитывало чат случайно, а вход в беседу начинался с чистого листа.
 * 2) На вкладке «Чаты» клавиша `Escape` (по канону «один Escape = один слой»,
 *    после закрытия поповеров/модалок/треда/редактора) закрывает активный чат.
 */
export function useMessengerDismiss({
  containerRef,
  tab,
  conversationId,
  threadRootId,
  onBackToList,
}: {
  containerRef: RefObject<HTMLElement | null>;
  tab: string;
  conversationId?: string;
  threadRootId: string | null;
  onBackToList?: () => void;
}): void {
  useEffect(() => {
    if ((!conversationId && !threadRootId) || !onBackToList) return;
    return subscribeShellHide(() => onBackToList());
  }, [conversationId, threadRootId, onBackToList]);

  useEffect(() => {
    if (tab !== 'chats' || !conversationId || threadRootId || !onBackToList) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (event.defaultPrevented && !isEscapePassthrough(event)) return;
      if (hasOpenPopperLayer() || isModalLayerOpen()) return;
      // Если поверх мессенджера открыта карточка слайдера — Escape принадлежит ей.
      const dialogs = document.querySelectorAll('[role="dialog"]');
      if (dialogs.length > 0) {
        const top = dialogs[dialogs.length - 1];
        const mine = containerRef.current?.closest('[role="dialog"]') ?? null;
        if (top !== mine) return;
      }
      consumeEscape(event);
      onBackToList();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [containerRef, tab, conversationId, threadRootId, onBackToList]);
}
