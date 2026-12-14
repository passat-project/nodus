import { useEffect, type RefObject } from 'react';
import { popupAvoidRectSchema, type PopupAvoidRect } from '@nodus/contracts';

import { getDesktopBridge } from './desktop-bridge-global.js';

/**
 * Ширина правой полосы окна (CSS-px), в которой компоузер потенциально
 * пересекается со столбиком десктопных попапов (360 px + 14 px отступа + запас).
 * Если одновременно открыты лента канала слева и панель треда справа, левый
 * компоузер не попадает в эту полосу и не сдвигает попапы над тредом (#1502).
 */
export const POPUP_AVOID_STRIP_PX = 400;

/** Короткий trailing debounce (мс) для частых событий ресайза/переходов. */
const MEASURE_DEBOUNCE_MS = 60;

/** Простой прямоугольник элемента в координатах viewport (подмножество DOMRect). */
export interface ViewportBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Проверяет, поддерживает ли текущая десктоп-оболочка команду зоны обхода попапов. */
export function hasPopupAvoidBridge(): boolean {
  return typeof getDesktopBridge()?.setPopupAvoidRect === 'function';
}

/**
 * Отправляет в десктоп-оболочку прямоугольник видимого поля ввода (`ChatComposer`)
 * либо `null`, если полей ввода в зоне попапов больше нет (#1502). Best-effort:
 * в браузере и на старых оболочках — тихий no-op.
 */
export function desktopSetPopupAvoidRect(rect: PopupAvoidRect | null): void {
  const bridge = getDesktopBridge();
  const send = bridge?.setPopupAvoidRect;
  if (typeof send !== 'function') return;
  if (rect !== null) {
    const parsed = popupAvoidRectSchema.safeParse(rect);
    if (!parsed.success) return;
    try {
      void send.call(bridge, parsed.data).catch(() => undefined);
    } catch {
      // старый или закрытый мост — на работу UI не влияет
    }
    return;
  }
  try {
    void send.call(bridge, null).catch(() => undefined);
  } catch {
    // старый или закрытый мост — на работу UI не влияет
  }
}

/**
 * Чистый расчёт итогового прямоугольника зоны обхода по списку видимых
 * компоузеров в текущем viewport. Берёт все видимые элементы, заходящие в
 * правую полосу окна `POPUP_AVOID_STRIP_PX`, и объединяет их в один bounding box.
 * Округляет наружу (`floor`/`ceil`), чтобы субпиксельный край не вырождался в `left === right`.
 */
export function selectAvoidRect(
  boxes: readonly ViewportBox[],
  viewportWidth: number,
  viewportHeight: number,
  dpr: number,
): PopupAvoidRect | null {
  if (
    !Number.isFinite(viewportWidth) ||
    !Number.isFinite(viewportHeight) ||
    viewportWidth <= 0 ||
    viewportHeight <= 0 ||
    !Number.isFinite(dpr) ||
    dpr < 0.5 ||
    dpr > 8
  ) {
    return null;
  }
  const stripLeft = Math.max(0, viewportWidth - POPUP_AVOID_STRIP_PX);
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  let found = false;

  for (const box of boxes) {
    const w = box.right - box.left;
    const h = box.bottom - box.top;
    if (w <= 0 || h <= 0) continue;
    if (
      box.bottom <= 0 ||
      box.top >= viewportHeight ||
      box.right <= 0 ||
      box.left >= viewportWidth
    ) {
      continue;
    }
    if (box.right <= stripLeft) continue;
    const cLeft = Math.max(0, box.left);
    const cTop = Math.max(0, box.top);
    const cRight = Math.min(viewportWidth, box.right);
    const cBottom = Math.min(viewportHeight, box.bottom);
    if (cRight <= cLeft || cBottom <= cTop) continue;
    found = true;
    if (cLeft < left) left = cLeft;
    if (cTop < top) top = cTop;
    if (cRight > right) right = cRight;
    if (cBottom > bottom) bottom = cBottom;
  }

  if (!found) return null;
  const fLeft = Math.floor(left);
  const fTop = Math.floor(top);
  const cRight = Math.ceil(right);
  const cBottom = Math.ceil(bottom);
  if (cRight <= fLeft || cBottom <= fTop) return null;
  return { left: fLeft, top: fTop, right: cRight, bottom: cBottom, dpr };
}

/** Проверяет, скрыт ли элемент через `inert`, `aria-hidden` или `visibility: hidden`
 *  (например, свёрнутая панель `AssistantPanel` с `invisible` и `aria-hidden="true"`). */
function isElementHidden(el: HTMLElement): boolean {
  if (!el.isConnected) return true;
  if (el.closest('[inert], [aria-hidden="true"]') !== null) return true;
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const style = window.getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none') return true;
  }
  return false;
}

/** Сравнивает два прямоугольника зоны обхода с порогом 1 px (дедуп IPC). */
function isSameRect(a: PopupAvoidRect | null, b: PopupAvoidRect | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    Math.abs(a.left - b.left) < 1 &&
    Math.abs(a.top - b.top) < 1 &&
    Math.abs(a.right - b.right) < 1 &&
    Math.abs(a.bottom - b.bottom) < 1 &&
    Math.abs(a.dpr - b.dpr) < 0.01
  );
}

/** Реестр смонтированных островков `ChatComposer` (синглтон на вкладку). */
const entries = new Map<symbol, HTMLElement>();
let resizeObserver: ResizeObserver | null = null;
let intersectionObserver: IntersectionObserver | null = null;
let rafId: number | null = null;
let rafScheduled = false;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let lastSent: PopupAvoidRect | null = null;
let hasSentOnce = false;

function pushRect(next: PopupAvoidRect | null): void {
  if (hasSentOnce && isSameRect(lastSent, next)) return;
  hasSentOnce = true;
  lastSent = next;
  desktopSetPopupAvoidRect(next);
}

function measureNow(): void {
  rafScheduled = false;
  rafId = null;
  if (entries.size === 0 || typeof window === 'undefined') {
    pushRect(null);
    return;
  }
  const boxes: ViewportBox[] = [];
  for (const el of entries.values()) {
    if (isElementHidden(el)) continue;
    const r = el.getBoundingClientRect();
    boxes.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
  }
  const dpr =
    typeof window.devicePixelRatio === 'number' && window.devicePixelRatio > 0
      ? window.devicePixelRatio
      : 1;
  pushRect(selectAvoidRect(boxes, window.innerWidth, window.innerHeight, dpr));
}

function scheduleImmediate(): void {
  if (typeof window === 'undefined') return;
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  if (rafScheduled) return;
  rafScheduled = true;
  const id = window.requestAnimationFrame(measureNow);
  if (rafScheduled) rafId = id;
}

/** Короткий trailing debounce для частых событий ресайза и CSS-переходов. */
function scheduleDebounced(): void {
  if (typeof window === 'undefined') return;
  if (debounceTimer !== null) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    scheduleImmediate();
  }, MEASURE_DEBOUNCE_MS);
}

function handleTransitionEnd(event: Event): void {
  const target = event.target;
  if (!(target instanceof Node)) return;
  for (const el of entries.values()) {
    if (target === el || target.contains(el)) {
      scheduleDebounced();
      return;
    }
  }
}

function handlePageHide(): void {
  lastSent = null;
  hasSentOnce = false;
  desktopSetPopupAvoidRect(null);
}

function attachListeners(): void {
  if (typeof window === 'undefined') return;
  window.addEventListener('resize', scheduleDebounced);
  window.addEventListener('pagehide', handlePageHide);
  document.addEventListener('transitionend', handleTransitionEnd, true);
  if (typeof ResizeObserver !== 'undefined' && !resizeObserver) {
    resizeObserver = new ResizeObserver(() => scheduleDebounced());
  }
  if (typeof IntersectionObserver !== 'undefined' && !intersectionObserver) {
    intersectionObserver = new IntersectionObserver(() => scheduleDebounced(), {
      threshold: [0, 0.01, 0.5, 1],
    });
  }
}

function detachListeners(): void {
  if (typeof window !== 'undefined') {
    window.removeEventListener('resize', scheduleDebounced);
    window.removeEventListener('pagehide', handlePageHide);
    document.removeEventListener('transitionend', handleTransitionEnd, true);
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
  }
  rafScheduled = false;
  resizeObserver?.disconnect();
  resizeObserver = null;
  intersectionObserver?.disconnect();
  intersectionObserver = null;
}

/**
 * Регистрирует островок `ChatComposer` в реестре зоны обхода десктопных попапов (#1502).
 * Вне десктоп-оболочки (и на старых версиях оболочки) работает как бесплатный no-op.
 */
export function usePopupAvoidZone(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    if (!hasPopupAvoidBridge()) return;
    const el = ref.current;
    if (!el) return;
    const token = Symbol('popup-avoid-composer');
    const wasEmpty = entries.size === 0;
    entries.set(token, el);
    if (wasEmpty) attachListeners();
    resizeObserver?.observe(el);
    intersectionObserver?.observe(el);
    scheduleImmediate();
    return () => {
      entries.delete(token);
      resizeObserver?.unobserve(el);
      intersectionObserver?.unobserve(el);
      if (entries.size === 0) {
        detachListeners();
        pushRect(null);
      } else {
        scheduleImmediate();
      }
    };
  }, [ref]);
}

/** Сброс внутреннего состояния реестра — только для unit-тестов. */
export function __resetPopupAvoidZoneForTests(): void {
  entries.clear();
  detachListeners();
  lastSent = null;
  hasSentOnce = false;
}
