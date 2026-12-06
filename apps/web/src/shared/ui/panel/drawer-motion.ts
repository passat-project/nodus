import { useEffect, useState } from 'react';

/**
 * Единый стандарт движения выдвижных панелей портала (#1266).
 *
 * Основан на мировых best practices (Apple HIG / Vaul / Emil Kowalski):
 * - сильная кривая торможения `cubic-bezier(0.32, 0.72, 0, 1)` даёт мгновенный
 *   отзывчивый старт и мягкую посадку без «рубленой» остановки;
 * - длительность 240 мс остаётся ниже порога 300 мс (ощущается быстрой на
 *   частых кликах, но достаточно плавной для панелей шириной 300–384 px).
 *
 * Классы заданы полными статическими строками Tailwind, чтобы генератор
 * утилит включал их в бандл без зависимости от `globals.css`.
 */

/** Единая длительность раскрытия и сворачивания выдвижных панелей (мс). */
export const DRAWER_DURATION_MS = 240;

/** Единая кривая замедления (iOS/Vaul drawer deceleration). */
export const DRAWER_EASING = 'cubic-bezier(0.32, 0.72, 0, 1)';

/** Переход ширины вталкивающей боковой панели. */
export const DRAWER_WIDTH_TRANSITION =
  'transition-[width] duration-[240ms] ease-[cubic-bezier(0.32,0.72,0,1)]';

/** Переход ширины и прозрачности для панелей со схлопывающимся бордером/фоном. */
export const DRAWER_WIDTH_OPACITY_TRANSITION =
  'transition-[width,opacity] duration-[240ms] ease-[cubic-bezier(0.32,0.72,0,1)]';

/** Переход положения оверлейного выдвижного листа (GPU-композитор: transform + opacity). */
export const DRAWER_SURFACE_TRANSITION =
  'transition-[transform,opacity] duration-[240ms] ease-[cubic-bezier(0.32,0.72,0,1)]';

/** Переход плавающего оверлейного окна, отслеживающего также ось контура (`top`). */
export const DRAWER_OVERLAY_TRANSITION =
  'transition-[width,visibility,top] duration-[240ms] ease-[cubic-bezier(0.32,0.72,0,1)]';

/**
 * Удерживает последнее непустое значение на время закрытия выдвижной панели:
 * пока обёртка плавно схлопывается к нулевой ширине, внутри остаётся последнее
 * содержимое, а не пустой фон. Обновляется синхронно при рендере без ref-чтений
 * и лишних эффектов (канон React 19).
 */
export function useLastPresent<T>(value: T | null | undefined): T | null {
  const [last, setLast] = useState<T | null>(() => value ?? null);
  if (value != null && !Object.is(value, last)) {
    setLast(value);
  }
  return value ?? last;
}

/**
 * Удерживает последнее непустое значение на время анимации закрытия (`holdMs`),
 * а затем очищает его в `null`: пока панель плавно схлопывается к нулю,
 * содержимое остаётся на месте (без пустой рамки), а по завершении перехода
 * тяжёлое дерево и активные подписки (например, тред канала) размонтируются.
 * При повторном открытии до конца закрытия таймер отменяется без рывка.
 */
export function usePresenceValue<T>(
  value: T | null | undefined,
  holdMs = DRAWER_DURATION_MS,
): T | null {
  const [held, setHeld] = useState<T | null>(() => value ?? null);
  if (value != null && !Object.is(value, held)) {
    setHeld(value);
  }
  useEffect(() => {
    if (value != null || held === null) return;
    const timer = window.setTimeout(() => setHeld(null), holdMs + 20);
    return () => window.clearTimeout(timer);
  }, [value, held, holdMs]);
  return value ?? held;
}
