import { ui } from '@nodus/contracts';
import { useEffect, type RefObject } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { JUMP_TTL_MS, useFlashStore, useJumpStore } from './jump-store.js';
import { ensureOlderPage, hasOlderMessages } from './messages-history.js';
import { revealMessage, scrollMessageIntoView } from './scroll-jump.js';
import type { FeedWindowApi } from './use-feed-window.js';

/**
 * Исполнитель прыжка к сообщению (A2/A3/A7, #87; скролл-политика — вердикт
 * 25.09): монтируется лентой-владельцем, получает запрос из jump-store.
 * Сначала решение «видно/не видно» (scroll-jump.ts): цель полностью в области
 * прокрутки — ТОЛЬКО вспышка, ноль скролла; не видна — плавный скролл внутрь
 * контейнера ленты (центр, кламп низа — лента не отрывается от низа, дыр нет;
 * scrollIntoView/спейсер примитива не используются — они и рвали низ).
 * Семантика TUIChat: цель в DOM — reveal+вспышка; лента ещё грузится — ждём
 * (запрос не теряется при навигации из другой беседы).
 *
 * #307: цель старее загруженного окна — НЕ тост, а бэкфилл: страница за
 * страницей догружаем историю (ensureOlderPage), эффект перезапускается на
 * выросшем кэше; лимит попыток режет глубокий промах, исчерпание — тост.
 *
 * #1134: лента виртуализована — строки цели может не быть в DOM (вне окна
 * ленты). Тогда перелёт ведёт таблица окна (scrollTarget): окно следует за
 * экраном каждый кадр, у цели строка смонтирована — доводка по живой
 * геометрии и вспышка. Перелёт остаётся плавным на любое расстояние.
 */
const BACKFILL_PAGE_LIMIT = 30;

/** Счётчик бэкфилл-попыток прыжка (по nonce — переживает ререндеры резидента). */
const backfillAttempts = new Map<number, number>();

export function useJumpResponder(match: {
  conversationId: string;
  threadRootId: string | null;
  itemCount: number;
  /** Прокручиваемый контейнер ленты: viewport MessageScroller либо div ленты
   *  канала (channel-feed). Якоря data-message-id ставит MessageRow. */
  containerRef: RefObject<HTMLElement | null>;
  /** Механика окна ленты: цель в кэше, но вне окна DOM. */
  feedWindow?: FeedWindowApi | null;
}): void {
  const queryClient = useQueryClient();
  const target = useJumpStore((s) => s.target);
  const { conversationId, threadRootId, itemCount, containerRef, feedWindow } = match;

  useEffect(() => {
    if (!target) return;
    if (target.conversationId !== conversationId) return;
    if ((target.threadRootId ?? null) !== threadRootId) return;
    const consume = () => {
      backfillAttempts.delete(target.nonce);
      useJumpStore.getState().consume(target.nonce);
    };
    if (Date.now() - target.requestedAt > JUMP_TTL_MS) {
      consume();
      return;
    }
    if (itemCount === 0) return; // лента грузится — effect перезапустится на данных
    const container = containerRef.current;
    const el = container?.querySelector(`[data-message-id="${CSS.escape(target.messageId)}"]`);
    if (container && el instanceof HTMLElement) {
      consume();
      revealMessage(el, container);
      useFlashStore.getState().flash(target.messageId);
      return;
    }
    // Строки цели нет в DOM, но она в ленте — вне окна: плавный перелёт по
    // таблице окна (окно следует за экраном), вспышка у цели. Цели в ленте
    // нет — полёт не стартует, её ищет бэкфилл ниже.
    if (container && feedWindow) {
      const messageId = target.messageId;
      const targetTop = feedWindow.scrollTarget(messageId, { align: 'center' });
      if (targetTop !== null) {
        consume();
        const longDistance =
          Math.abs(targetTop - container.scrollTop) > Math.max(1200, container.clientHeight * 1.5);
        if (longDistance) {
          // Дальний прыжок по виртуальной ленте не анимируем через тысячи
          // пикселей: перестановка окна и захват якоря на каждом кадре давали
          // layout thrash и ощущение лага (вердикт владельца 01.12). Сначала
          // монтируем цель, затем садимся мгновенно и точно; короткие прыжки
          // остаются плавными.
          if (
            feedWindow.reveal(messageId, (row) => {
              scrollMessageIntoView(row, container, {
                align: 'center',
                behavior: 'auto',
                afterScroll: feedWindow.afterScroll,
                onDone: () => useFlashStore.getState().flash(messageId),
              });
            })
          ) {
            return;
          }
        }
        scrollMessageIntoView(
          () =>
            container.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(messageId)}"]`),
          container,
          {
            align: 'center',
            behavior: 'smooth',
            flight: () => feedWindow.scrollTarget(messageId, { align: 'center' }),
            mount: () => feedWindow.mountAround(messageId),
            afterScroll: feedWindow.afterScroll,
            onDone: () => useFlashStore.getState().flash(messageId),
          },
        );
        return;
      }
    }
    // Цель вне окна — бэкфилл истории (#307): по странице за перезапуск
    // эффекта; страница не дала роста (граница кончилась) — тост сразу.
    if (hasOlderMessages(queryClient, conversationId, threadRootId)) {
      const attempts = (backfillAttempts.get(target.nonce) ?? 0) + 1;
      backfillAttempts.set(target.nonce, attempts);
      if (attempts <= BACKFILL_PAGE_LIMIT) {
        void ensureOlderPage(queryClient, conversationId, threadRootId).then((loaded) => {
          if (!loaded) {
            consume();
            toast(ui.chat.jumpNotFound);
          }
        });
        return; // без consume: эффект перезапустится на выросшем кэше
      }
    }
    consume();
    toast(ui.chat.jumpNotFound);
  }, [containerRef, conversationId, feedWindow, itemCount, queryClient, target, threadRootId]);
}

/** Null-компонент для монтажа хука внутри MessageScrollerProvider лент. */
export function JumpResponder(props: {
  conversationId: string;
  threadRootId: string | null;
  itemCount: number;
  containerRef: RefObject<HTMLElement | null>;
  feedWindow?: FeedWindowApi | null;
}): null {
  useJumpResponder(props);
  return null;
}
