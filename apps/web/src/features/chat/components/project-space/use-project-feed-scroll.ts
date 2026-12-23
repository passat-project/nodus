import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

import { DRAWER_DURATION_MS } from '../../../../shared/ui/panel/drawer-motion.js';

/** Запас удержания карточки после окончания анимации панели `ОБСУЖДЕНИЕ` (мс). */
export const FEED_HOLD_MS = DRAWER_DURATION_MS + 160;

/** Допуск в пикселях, в пределах которого считаем пользователя находящимся у дна ленты (#1511). */
const BOTTOM_PIN_THRESHOLD_PX = 36;

/** Клавиши ручной прокрутки, снимающие временное удержание карточки. */
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

/** Захваченное положение нижней кромки карточки и кэш её DOM-узла на момент клика «Обсудить». */
interface CardHold {
  cardId: string;
  bottom: number;
  el: HTMLElement | null;
}

/** Проверяет, находится ли фокус клавиатуры в поле ввода или редактируемом блоке. */
function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') {
    return true;
  }
  return target.closest('[contenteditable="true"],[contenteditable=""]') !== null;
}

/** Находит DOM-элемент карточки «Ленты» по идентификатору. */
function feedCardEl(viewport: HTMLElement, cardId: string): HTMLElement | null {
  return viewport.querySelector<HTMLElement>(`[data-feed-card-id="${CSS.escape(cardId)}"]`);
}

/**
 * Управляет прокруткой общей «Ленты» проекта (#1511, #1761):
 * - честная автоподклейка к низу при старте, росте карточек и WS-обновлениях;
 * - компенсация догрузки старых страниц истории без скачка;
 * - при открытии/закрытии правой панели `ОБСУЖДЕНИЕ` (смена `activeCardId`)
 *   удерживает нижнюю кромку кликнутой карточки на месте через `ResizeObserver`
 *   на время `FEED_HOLD_MS` (по образцу `useFeedStripHold`, без дублирующего rAF),
 *   не давая `onScroll` отцепить ленту от дна.
 */
export function useProjectFeedScroll({
  projectId,
  activeCardId,
  cardsLength,
  isLoading,
  pagesCount,
  viewportRef,
  contentRef,
}: {
  projectId: string;
  activeCardId: string | null;
  cardsLength: number;
  isLoading: boolean;
  pagesCount: number;
  viewportRef: RefObject<HTMLDivElement | null>;
  contentRef: RefObject<HTMLDivElement | null>;
}) {
  const hasViewport = !isLoading && cardsLength > 0;
  const pinnedToBottomRef = useRef(true);
  const loadingOlderRef = useRef(false);
  const prevScrollHeightRef = useRef(0);
  const prevPagesCountRef = useRef(0);
  const holdRef = useRef<CardHold | null>(null);
  const prevActiveCardIdRef = useRef<string | null>(activeCardId);
  const holdTimerRef = useRef(0);
  // Одноразовый пропуск захвата hold для конкретной карточки при программном прыжке
  // к непрочитанному (`jumpToUnread`), чтобы не спорить со smooth `scrollIntoView` (#1761).
  const skipHoldForCardIdRef = useRef<string | null>(null);

  /** Останавливает удержание и при переданном живом `vp` пересчитывает приклейку к дну. */
  const stopHold = (vp: HTMLElement | null) => {
    holdRef.current = null;
    window.clearTimeout(holdTimerRef.current);
    holdTimerRef.current = 0;
    if (vp && vp.isConnected) {
      const distFromBottom = vp.scrollHeight - vp.scrollTop - vp.clientHeight;
      pinnedToBottomRef.current = distFromBottom <= BOTTOM_PIN_THRESHOLD_PX;
    }
  };

  // Сброс состояния прокрутки при переключении проекта.
  useEffect(() => {
    pinnedToBottomRef.current = true;
    loadingOlderRef.current = false;
    skipHoldForCardIdRef.current = null;
    prevPagesCountRef.current = 0;
    stopHold(null);
  }, [projectId]);

  // Захватываем нижнюю кромку карточки при открытии или закрытии панели «ОБСУЖДЕНИЕ».
  useLayoutEffect(() => {
    const prev = prevActiveCardIdRef.current;
    prevActiveCardIdRef.current = activeCardId;
    const skipFor = skipHoldForCardIdRef.current;
    skipHoldForCardIdRef.current = null;
    if (prev === activeCardId || loadingOlderRef.current) return;
    if (skipFor && skipFor === activeCardId) return;
    stopHold(null);
    const affected = activeCardId ?? prev;
    const vp = viewportRef.current;
    if (!affected || !vp || !vp.isConnected) return;
    const el = feedCardEl(vp, affected);
    if (!el) return;
    const vpRect = vp.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    if (elRect.bottom <= vpRect.top || elRect.top >= vpRect.bottom) return;

    holdRef.current = { cardId: affected, bottom: elRect.bottom - vpRect.top, el };
    window.clearTimeout(holdTimerRef.current);
    holdTimerRef.current = window.setTimeout(() => stopHold(vp), FEED_HOLD_MS);
  }, [activeCardId, viewportRef]);

  useEffect(
    () => () => {
      window.clearTimeout(holdTimerRef.current);
    },
    [],
  );

  // Поддерживаем приклейку к самому низу или компенсируем догрузку старых страниц истории.
  useLayoutEffect(() => {
    const vp = viewportRef.current;
    if (!vp || !hasViewport) return;
    if (loadingOlderRef.current) {
      if (pagesCount > prevPagesCountRef.current) {
        const delta = vp.scrollHeight - prevScrollHeightRef.current;
        if (delta > 0) vp.scrollTop += delta;
        prevPagesCountRef.current = pagesCount;
        loadingOlderRef.current = false;
      }
      return;
    }
    prevPagesCountRef.current = pagesCount;
    if (!holdRef.current && pinnedToBottomRef.current) {
      vp.scrollTop = vp.scrollHeight;
    }
  }, [cardsLength, hasViewport, pagesCount, projectId, viewportRef]);

  // ResizeObserver на списке карточек и вьюпорте: синхронно перед отрисовкой
  // держит либо нижнюю кромку удерживаемой карточки, либо дно ленты.
  useEffect(() => {
    const vp = viewportRef.current;
    const content = contentRef.current;
    if (!hasViewport || !vp || !content || typeof ResizeObserver === 'undefined') return;
    const syncPosition = () => {
      if (!vp.isConnected) {
        stopHold(null);
        return;
      }
      if (loadingOlderRef.current) return;
      const hold = holdRef.current;
      if (hold) {
        let el = hold.el;
        if (!el || !el.isConnected) {
          el = feedCardEl(vp, hold.cardId);
          hold.el = el;
        }
        if (el) {
          const shift =
            el.getBoundingClientRect().bottom - vp.getBoundingClientRect().top - hold.bottom;
          if (Math.abs(shift) > 0.01) vp.scrollTop += shift;
          return;
        }
        // Карточка пропала из DOM (удаление/фильтр) — снимаем удержание и не прыгаем к дну.
        stopHold(vp);
        return;
      }
      if (pinnedToBottomRef.current) {
        vp.scrollTop = vp.scrollHeight;
      }
    };
    const ro = new ResizeObserver(syncPosition);
    ro.observe(content);
    ro.observe(vp);
    return () => ro.disconnect();
  }, [contentRef, hasViewport, projectId, viewportRef]);

  // Отслеживаем ручной скролл и снимаем удержание при вводе читателя.
  useEffect(() => {
    const vp = viewportRef.current;
    if (!hasViewport || !vp) return;
    const cancelHold = () => {
      if (!holdRef.current) return;
      stopHold(vp);
    };
    const onScroll = () => {
      // Во время анимации панели scrollHeight растёт быстрее ResizeObserver — не сбрасываем приклейку.
      if (loadingOlderRef.current || holdRef.current) return;
      const distFromBottom = vp.scrollHeight - vp.scrollTop - vp.clientHeight;
      pinnedToBottomRef.current = distFromBottom <= BOTTOM_PIN_THRESHOLD_PX;
    };
    const onPointerDown = (e: PointerEvent) => {
      if (e.target === vp) cancelHold();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isEditableTarget(e.target)) return;
      if (SCROLL_KEYS.has(e.key)) cancelHold();
    };
    vp.addEventListener('scroll', onScroll, { passive: true });
    vp.addEventListener('wheel', cancelHold, { passive: true });
    vp.addEventListener('touchstart', cancelHold, { passive: true });
    vp.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      vp.removeEventListener('scroll', onScroll);
      vp.removeEventListener('wheel', cancelHold);
      vp.removeEventListener('touchstart', cancelHold);
      vp.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [hasViewport, projectId, viewportRef]);

  /** Готовит флаги перед догрузкой более ранней страницы истории (с полной отменой удержания). */
  function beginLoadOlder() {
    stopHold(null);
    pinnedToBottomRef.current = false;
    loadingOlderRef.current = true;
    prevPagesCountRef.current = pagesCount;
    prevScrollHeightRef.current = viewportRef.current?.scrollHeight ?? 0;
  }

  /** Снимает ожидание догрузки, если число страниц не изменилось. */
  function finishLoadOlderIfUnchanged(nextPagesCount?: number) {
    if ((nextPagesCount ?? 0) <= prevPagesCountRef.current) {
      loadingOlderRef.current = false;
    }
  }

  /** Снимает приклейку к дну и удержание перед программным прыжком к непрочитанному. */
  function detachForJump(targetCardId?: string) {
    stopHold(null);
    skipHoldForCardIdRef.current =
      targetCardId && targetCardId !== prevActiveCardIdRef.current && !loadingOlderRef.current
        ? targetCardId
        : null;
    pinnedToBottomRef.current = false;
  }

  /** Плавно возвращает ленту к самым свежим карточкам и снова приклеивает её к дну. */
  function scrollToBottom() {
    stopHold(null);
    skipHoldForCardIdRef.current = null;
    pinnedToBottomRef.current = true;
    const vp = viewportRef.current;
    if (!vp) return;
    if (typeof vp.scrollTo === 'function') {
      vp.scrollTo({ top: vp.scrollHeight, behavior: 'smooth' });
    } else {
      vp.scrollTop = vp.scrollHeight;
    }
  }

  return { beginLoadOlder, finishLoadOlderIfUnchanged, detachForJump, scrollToBottom };
}
