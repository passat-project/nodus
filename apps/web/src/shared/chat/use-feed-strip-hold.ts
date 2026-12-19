import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

import { captureStripHold, stripHoldShift, type StripHold } from './feed-window-geometry.js';
import type { ThreadStripHold } from './use-thread-strip-hold.js';

/** Клавиши, которыми читатель прокручивает ленту вручную. */
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

/** Проверяет, находится ли фокус клавиатуры в поле ввода или редактируемом блоке. */
function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') {
    return true;
  }
  return target.closest('[contenteditable="true"],[contenteditable=""]') !== null;
}

/**
 * Управляет временным нижним якорем полосы обсуждения поста (#1636) для `useFeedWindow`:
 * захватывает `[data-thread-strip]` в точке клика при смене эпохи/поста и снимает
 * удержание при ручном вводе читателя (колесо, касание, скроллбар, клавиши прокрутки
 * вне полей ввода — автофокус в композер треда и ввод текста не срывают удержание).
 */
export function useFeedStripHold(
  viewportRef: RefObject<HTMLElement | null>,
  holdStrip: ThreadStripHold | null,
): RefObject<StripHold | null> {
  const stripHold = useRef<StripHold | null>(null);
  const heldStripKey = useRef<string | null>(null);

  useLayoutEffect(() => {
    const key = holdStrip ? `${holdStrip.epoch}:${holdStrip.messageId}` : null;
    if (heldStripKey.current === key) return;
    heldStripKey.current = key;
    const viewport = viewportRef.current;
    stripHold.current =
      holdStrip && viewport ? captureStripHold(viewport, holdStrip.messageId) : null;
  }, [holdStrip, viewportRef]);

  useEffect(() => {
    if (!holdStrip) return;
    const viewport = viewportRef.current;
    if (!viewport) return;
    const cancel = (): void => {
      stripHold.current = null;
    };
    const onPointerDown = (e: PointerEvent): void => {
      if (e.target === viewport) cancel();
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || isEditableTarget(e.target)) return;
      if (SCROLL_KEYS.has(e.key)) cancel();
    };
    viewport.addEventListener('wheel', cancel, { passive: true });
    viewport.addEventListener('touchstart', cancel, { passive: true });
    viewport.addEventListener('touchmove', cancel, { passive: true });
    viewport.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      viewport.removeEventListener('wheel', cancel);
      viewport.removeEventListener('touchstart', cancel);
      viewport.removeEventListener('touchmove', cancel);
      viewport.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [holdStrip, viewportRef]);

  return stripHold;
}

/**
 * Вычисляет сдвиг удержания полосы поста; если полоса пропала из DOM (выгружена
 * окном или перестроена), сбрасывает ссылку, чтобы строка не дёрнулась при возврате.
 */
export function resolveStripHoldShift(
  stripHold: RefObject<StripHold | null>,
  viewport: HTMLElement,
): number | null {
  const active = stripHold.current;
  if (!active) return null;
  const shift = stripHoldShift(active, viewport);
  if (shift === null) stripHold.current = null;
  return shift;
}
