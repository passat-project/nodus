import { useCallback, useEffect, useRef, type RefObject } from 'react';

import type { ChatMessage } from '@nodus/contracts';

import { useFlashStore, useJumpStore } from './jump-store.js';
import { scrollMessageIntoView } from './scroll-jump.js';
import { releaseScrollOwner } from './scroll-owner.js';
import { findFirstUnreadId } from './unread-divider.js';
import { resolveUnreadAnchorScroll, unreadDividerContextMargin } from './unread-scroll-margin.js';
import type { FeedWindowApi } from './use-feed-window.js';

/**
 * Якорь «открыть на первом непрочитанном» (раунд 3, паттерн Telegram
 * «open at first unread + divider»; раунд 4 — надёжность и координация):
 *
 * - Решение принимает decideOpenAnchor ПО готовности списка бесед (гейт в
 *   conversation-pane): холодный deep-link раньше молча открывался в конец,
 *   и авто-догон «прочитывал» хвост.
 * - Jump-цель (цитата/пин-бар/«Переслано от») ПОБЕЖДАЕТ якорь непрочитанных —
 *   иначе два механизма дёргают ленту по очереди («навигация с 3–4 попыток»).
 * - Прокрутка — ТОЛЬКО кламп-скролл scrollMessageIntoView (без scrollToMessage
 *   примитива: его align:start/center дорастит спейсер под контентом, когда
 *   цель в последнем экране — «огромный зазор» между пузырями и композером,
 *   вердикт раунда 4). Первые данные приходят на скелетоне: дефолтный «в
 *   конец» примитив применяет к скелетону и НЕ повторяет на данных, наш
 *   якорь срабатывает при данных — единственное видимое движение ленты.
 *
 * autoScroll включается только после якоря: пока пользователь не долистал
 * сам до низа, новые сообщения ленту не дёргают (модальный autoScroll
 * примитива: following-bottom включается фактом нахождения у низа).
 * Первое непрочитанное вне ОКНА ленты (виртуализация, #1134) — окно
 * монтируется к цели и скролл идёт по смонтированной строке; старше
 * загруженной истории — остаёмся на дне (дозагрузка назад — задел #117).
 */

export function UnreadAnchor({
  items,
  isLoading,
  isFetching = false,
  anchorSeq,
  meId,
  jump,
  viewportRef,
  feedWindow,
  onAnchored,
}: {
  items: readonly ChatMessage[];
  isLoading: boolean;
  /** Идёт рефеч (в т.ч. фоновый на устаревшем кэше): якорь ждёт ГОТОВЫЕ
   * данные, иначе фиксируется на старом окне и не находит непрочитанное,
   * приехавшее рефечем позже (#880 — клик по попапу не докручивал ленту). */
  isFetching?: boolean;
  /** Порог непрочитанности (myLastReadSeq); null — непрочитанных нет. */
  anchorSeq: number | null;
  /** id текущего пользователя: свои сообщения границей непрочитанных не бывают (#1569). */
  meId?: string;
  /** Jump-цель открытия (победа над якорем непрочитанных, open-anchor.ts). */
  jump: { messageId: string; nonce: number } | null;
  /** Viewport ленты-хозяина (кламп-скролл идёт по нему). */
  viewportRef: RefObject<HTMLElement | null>;
  /** Механика окна ленты (#1134): непрочитанное вне окна DOM — окно к цели. */
  feedWindow: FeedWindowApi;
  onAnchored: () => void;
}): null {
  const settled = useRef(false);
  const disposedRef = useRef(false);
  const afterScrollQueuedRef = useRef(false);
  const feedWindowRef = useRef(feedWindow);
  feedWindowRef.current = feedWindow;

  useEffect(() => {
    disposedRef.current = false;
    return () => {
      disposedRef.current = true;
    };
  }, []);

  // Откладываем `feedWindow.afterScroll()` (содержащий `flushSync`) в microtask,
  // чтобы не вызывать `flushSync` синхронно внутри `useEffect` или `useLayoutEffect`
  // (`feedWindow.reveal`) в CommitContext React 19 (#1611).
  const scheduleAfterScroll = useCallback((): void => {
    if (afterScrollQueuedRef.current) return;
    afterScrollQueuedRef.current = true;
    queueMicrotask(() => {
      afterScrollQueuedRef.current = false;
      if (!disposedRef.current) feedWindowRef.current.afterScroll();
    });
  }, []);

  // Строго `useEffect`, не `useLayoutEffect`: при тёплом входе `MessageScroller`
  // применяет стартовый прыжок «в конец» в `useLayoutEffect` провайдера, а при
  // холодном входе `FeedLoadingPlaceholder` завершает этот прыжок ещё на маунте
  // до прихода данных (#1868 — в React 19 `SyncLane` `flushPassiveEffects`
  // выполняется синхронно ДО `MutationObserver`, поэтому отложенный прыжок
  // примитива перетирал бы якорь). Если цель не найдена (прочитано на другом
  // устройстве, удалено или старше загруженного окна), якорь сам ставит ленту на дно.
  useEffect(() => {
    // Ждём готовые данные: устаревший кэш (isLoading=false, isFetching=true)
    // не содержит нового сообщения — фиксация на нём теряла якорь (#880).
    if (settled.current || isLoading || isFetching) return;
    settled.current = true;
    const viewport = viewportRef.current;
    // Безопасный fallback на дно без синхронного `flushSync` внутри `useEffect` (#1868).
    const scrollToBottom = (): void => {
      if (!viewport || items.length === 0) return;
      releaseScrollOwner(viewport);
      if (!feedWindow.isTailMounted()) {
        feedWindow.revealTail(() => {
          const current = viewportRef.current;
          if (current) {
            current.scrollTop = Math.max(0, current.scrollHeight - current.clientHeight);
          }
        });
        return;
      }
      viewport.scrollTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
      scheduleAfterScroll();
    };
    const scrollTo = (
      messageId: string,
      align: 'start' | 'center',
      margin?: number,
      preferDivider = false,
    ): boolean => {
      // Резолвер, не узел: за время доводки (~0.5 с) окно ленты может
      // пересоздать строку — захваченный узел «отсыхает» (scroll-jump.ts).
      const rowOf = (): HTMLElement | null => {
        const vp = viewportRef.current;
        if (!vp) return null;
        if (preferDivider) {
          const divider = vp.querySelector<HTMLElement>(
            `[data-divider-for="${CSS.escape(messageId)}"]`,
          );
          if (divider) return divider;
        }
        return vp.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(messageId)}"]`);
      };
      const applyScroll = (current: HTMLElement): void => {
        // Для якоря непрочитанных (`preferDivider`) расчёт цели идёт через
        // `resolveUnreadAnchorScroll` как на кадре 0, так и в живой доводке
        // `settleByGeometry` (#1611): пока весь хвост от плашки до дна (включая
        // чип «Просмотрено» и поздно догрузившийся стикер без размеров) помещается
        // ниже `DayBubble`, лента удерживается точно на дне; если вырос выше —
        // плашка встаёт с контекстом `96..180 px` сверху.
        if (preferDivider && align === 'start') {
          scrollMessageIntoView(rowOf, current, {
            align,
            margin,
            afterScroll: scheduleAfterScroll,
            resolveScrollTop: (node, container) =>
              resolveUnreadAnchorScroll(container, node)?.scrollTop ?? null,
          });
          return;
        }
        scrollMessageIntoView(rowOf, current, {
          align,
          margin,
          afterScroll: scheduleAfterScroll,
        });
      };
      if (viewport && rowOf()) {
        applyScroll(viewport);
        return true;
      }
      // Строки нет в DOM — вне окна ленты: окно монтируется к цели, скролл —
      // после монтажа (до отрисовки) и также через резолвер `rowOf`.
      return Boolean(
        viewport &&
        feedWindow.reveal(messageId, () => {
          const current = viewportRef.current;
          if (current) applyScroll(current);
        }),
      );
    };
    if (jump !== null) {
      // Цель в окне — запрос исполнен здесь (исполнитель прыжка молчит),
      // вспышка как у обычного прыжка. Цели нет — до бэкфилла `JumpResponder`
      // держим низ ленты, затем он догрузит историю или покажет тост «недоступно».
      if (scrollTo(jump.messageId, 'center')) {
        useJumpStore.getState().consume(jump.nonce);
        useFlashStore.getState().flash(jump.messageId);
      } else {
        scrollToBottom();
      }
      onAnchored();
      return;
    }
    // Непрочитанные исчезли/неизвестны или лента пуста (прочитано с другого
    // устройства, вычищенные данные) — открываем ленту точно на дне и снимаем
    // блокировку autoScroll немедленно.
    if (anchorSeq === null || items.length === 0) {
      scrollToBottom();
      onAnchored();
      return;
    }
    const firstUnreadId = findFirstUnreadId(items, anchorSeq, meId);
    const anchored =
      firstUnreadId !== null &&
      scrollTo(
        firstUnreadId,
        'start',
        unreadDividerContextMargin(viewport?.clientHeight ?? 0),
        true,
      );
    // Нет цели в окне (все непрочитанные свои/удалены или старше кэша) — ставим дно.
    if (!anchored) {
      scrollToBottom();
    }
    onAnchored();
  }, [
    items,
    isLoading,
    isFetching,
    anchorSeq,
    meId,
    jump,
    viewportRef,
    feedWindow,
    onAnchored,
    scheduleAfterScroll,
  ]);

  return null;
}
