import { Loader2 } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { cn } from '@nodus/ui/lib/utils';

import { DAY_PILL_CLASS } from './day-chip.js';

/**
 * Плавающая дата над лентой (#997, модель Telegram): сверху по центру (`top-2`)
 * — капсула с датой видимой части переписки в том же стиле (`DAY_PILL_CLASS`),
 * что и инлайн-чипы дат (`DayChip`).
 *
 * Механика без дублей, скачков и фоновых артефактов:
 * - **Прилипание на линии `top-2`:** как только инлайн-чип (`DayChip`) доезжает
 *   до `stickyTop`, `DayBubble` перехватывает его дату в той же точке и прячет
 *   перекрытый инлайн-чип (`visibility: hidden`), пока его низ не уйдёт выше
 *   кромки вьюпорта.
 * - **Нет ложного чипа на границе пакета:** пока `hasMore === true`, хосты не
 *   рендерят инлайн `DayChip` над `runIndex === 0`, а `DayBubble` держит дату
 *   самого верхнего блока (`alwaysShowTop`) — при подгрузке пакетов сзади
 *   плашки ничего не мелькает.
 * - **Выталкивание (push-up) при смене дня:** подъезжающий чип нового дня
 *   плавно сдвигает плашку вверх через `transform: translateY(...)` без лишних
 *   React-ререндеров на каждый пиксель.
 * - **Окно ленты (#1134):** при перестановках окна (высота `content` не
 *   меняется, `ResizeObserver` молчит) `MutationObserver` пересчитывает дату
 *   синхронно в том же кадре до отрисовки — без 1-кадровых артефактов.
 * - **Спиннер догрузки (`loading`):** появляется СРАЗУ слева от чипа даты
 *   (`right-full mr-1.5`, вне потока — чип не сдвигается с центра) и держится
 *   минимум 300 мс с плавным fade (`transition-opacity`), чтобы даже быстрая
 *   подгрузка читалась спокойно, а не мигала одним кадром.
 */

/** Геометрия маркера дня в координатах окна (`getBoundingClientRect`). */
export interface DayBubbleMarker {
  label: string;
  /** `true` — видимый инлайн-чип (`DayChip`), `false` — маркер дня блока окна. */
  isChip: boolean;
  /** Верх элемента (px). */
  top: number;
  /** Низ элемента (px). */
  bottom: number;
}

/** Решение о состоянии плавающей даты на текущий кадр. */
export interface DayBubbleState {
  /** Текст плавающей даты; `null` — плашку не показываем. */
  label: string | null;
  /** Индекс инлайн-чипа в `markers`, который сейчас перекрыт плавающей датой и
   *  должен быть скрыт (`visibility: hidden`); `-1` — скрывать некого. */
  hiddenChipIndex: number;
  /** Сдвиг плашки вверх (px, `<= 0`) при выталкивании чипом следующего дня. */
  pushOffsetY: number;
}

/** Зазор (px) между толкаемой плавающей датой и подъезжающим чипом нового дня. */
const PUSH_GAP_PX = 4;
/** Допуск субпиксельного округления на линии `scrollTop = 0` (`pt-2 === top-2`). */
const STICKY_EPSILON_PX = 0.5;
/** Дефолтное смещение `top-2` (`0.5rem` при базовом 16px) — фолбэк для jsdom. */
const DEFAULT_STICKY_OFFSET_PX = 8;
/** Фолбэк высоты капсулы даты (px) до первого живого замера `offsetHeight`. */
const DEFAULT_BUBBLE_HEIGHT_PX = 24;
/** Минимальная длительность показа спиннера (мс), чтобы быстрая догрузка не мигала 1 кадром. */
export const MIN_SPINNER_VISIBLE_MS = 300;

/**
 * Чистый расчёт состояния плавающей даты по отсортированным в порядке DOM
 * маркерам (`[data-day-chip]` и `[data-feed-day]`): какой день показывать,
 * какой инлайн-чип спрятать от дубля и на сколько сдвинуть плашку вверх при
 * приближении следующего дня.
 */
export function resolveDayBubble(
  markers: readonly DayBubbleMarker[],
  viewportTop: number,
  options: {
    /** Отступ `top-2` плашки от верхнего края вьюпорта (px). */
    stickyOffsetPx?: number;
    /** Высота плашки даты (px) для расчёта дистанции выталкивания. */
    bubbleHeightPx?: number;
    /** Показывать дату самого верхнего маркера даже на `scrollTop = 0`:
     *  используется при `hasMore === true` (граница пакета без инлайн-чипа)
     *  и во время показа спиннера загрузки (чтобы спиннер всегда стоял слева от даты). */
    alwaysShowTop?: boolean;
  } = {},
): DayBubbleState {
  const stickyOffset = options.stickyOffsetPx ?? DEFAULT_STICKY_OFFSET_PX;
  const bubbleHeight = options.bubbleHeightPx ?? DEFAULT_BUBBLE_HEIGHT_PX;
  const stickyTop = viewportTop + stickyOffset;
  const pushLimit = stickyTop + bubbleHeight + PUSH_GAP_PX;

  let active: DayBubbleMarker | null = null;
  let lastChipAboveIndex = -1;
  let nextChip: DayBubbleMarker | null = null;
  let nextChipIndex = -1;

  for (let i = 0; i < markers.length; i++) {
    const marker = markers[i]!;
    if (marker.top < stickyTop - STICKY_EPSILON_PX) {
      active = marker;
      if (marker.isChip) lastChipAboveIndex = i;
      continue;
    }
    if (marker.isChip) {
      nextChip = marker;
      nextChipIndex = i;
      break;
    }
    // Блок дня ниже зоны выталкивания — дальнейшие чипы ещё ниже, искать не нужно.
    if (marker.top >= pushLimit) break;
  }

  if (active === null) {
    if (options.alwaysShowTop) {
      // На границе пакета (`hasMore`) инлайн-чипа сверху нет — берём дату
      // самого верхнего блока; если сверху стоит инлайн-чип (при загрузке на
      // самом верху), перехватываем его и скрываем оригинал от дубля.
      if (nextChip !== null && nextChip.top <= pushLimit) {
        return { label: nextChip.label, hiddenChipIndex: nextChipIndex, pushOffsetY: 0 };
      }
      const first = markers[0];
      if (first && !first.isChip) {
        const pushOffsetY =
          nextChip !== null && nextChip.top < pushLimit ? nextChip.top - pushLimit : 0;
        return { label: first.label, hiddenChipIndex: -1, pushOffsetY };
      }
    }
    return { label: null, hiddenChipIndex: -1, pushOffsetY: 0 };
  }

  // Прячем последний ушедший инлайн-чип, пока хотя бы 1 px его корпуса виден
  // в пределах вьюпорта — даже если активным уже стал нижележащий блок дня.
  const lastChipAbove = lastChipAboveIndex !== -1 ? markers[lastChipAboveIndex] : undefined;
  const hiddenChipIndex =
    lastChipAbove && lastChipAbove.bottom > viewportTop ? lastChipAboveIndex : -1;
  const pushOffsetY = nextChip !== null && nextChip.top < pushLimit ? nextChip.top - pushLimit : 0;

  return { label: active.label, hiddenChipIndex, pushOffsetY };
}

/** Отступ `top-2` (`0.5rem`) в живых CSS-пикселях с учётом `--ui-scale`. */
function measureStickyOffsetPx(): number {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return DEFAULT_STICKY_OFFSET_PX;
  }
  const rootFont = Number.parseFloat(window.getComputedStyle(document.documentElement).fontSize);
  return Number.isFinite(rootFont) && rootFont > 0 ? rootFont * 0.5 : DEFAULT_STICKY_OFFSET_PX;
}

/**
 * Плавная видимость спиннера загрузки: включается СРАЗУ при `loading === true`
 * (чтобы пользователь видел крутилку слева от даты и на быстрых локальных
 * подгрузках) и держится минимум `MIN_SPINNER_VISIBLE_MS`, исключая
 * 1-кадровые вспышки.
 */
function useLoadingSpinner(loading: boolean): boolean {
  const [visible, setVisible] = useState(loading);
  const shownAtRef = useRef<number>(loading ? Date.now() : 0);

  useEffect(() => {
    if (loading) {
      shownAtRef.current = Date.now();
      setVisible(true);
      return;
    }
    const elapsed = Date.now() - shownAtRef.current;
    const remaining = MIN_SPINNER_VISIBLE_MS - elapsed;
    if (remaining <= 0) {
      setVisible(false);
      return;
    }
    const timer = window.setTimeout(() => setVisible(false), remaining);
    return () => window.clearTimeout(timer);
  }, [loading]);

  return visible;
}

/** Наблюдение за плавающей датой и синхронное выталкивание/скрытие перекрытого чипа. */
function useDayBubbleController(
  viewportRef: RefObject<HTMLElement | null>,
  alwaysShowTop: boolean,
): { label: string | null; bubbleRef: (el: HTMLDivElement | null) => void } {
  const [label, setLabel] = useState<string | null>(null);
  const bubbleElRef = useRef<HTMLDivElement | null>(null);
  const hiddenChipRef = useRef<HTMLElement | null>(null);
  const pushOffsetRef = useRef(0);
  /** Ширина правой полосы прокрутки вьюпорта (`scrollbar-gutter: stable`):
   *  без вычета `DayBubble` центрировался по полной ширине контейнера, а
   *  инлайн `DayChip` — по `clientWidth`, из-за чего чип смещался на `S/2`. */
  const gutterRightRef = useRef(0);
  const alwaysShowTopRef = useRef(alwaysShowTop);
  alwaysShowTopRef.current = alwaysShowTop;
  const measureRef = useRef<() => void>(() => undefined);

  /** Привязать DOM-узел плашки и сразу применить актуальный сдвиг и правый вычет скроллбара. */
  const bubbleRef = useCallback((el: HTMLDivElement | null) => {
    bubbleElRef.current = el;
    if (el) {
      el.style.transform =
        pushOffsetRef.current < 0 ? `translateY(${pushOffsetRef.current}px)` : '';
      el.style.right = gutterRightRef.current > 0 ? `${gutterRightRef.current}px` : '';
    }
  }, []);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;

    let frame = 0;
    const setHiddenChip = (next: HTMLElement | null): void => {
      if (hiddenChipRef.current === next) return;
      if (hiddenChipRef.current) hiddenChipRef.current.style.visibility = '';
      if (next) next.style.visibility = 'hidden';
      hiddenChipRef.current = next;
    };

    const measure = (): void => {
      frame = 0;
      const nodes = Array.from(
        viewport.querySelectorAll<HTMLElement>('[data-day-chip], [data-feed-day]'),
      );
      const markers: DayBubbleMarker[] = nodes.map((el) => {
        const rect = el.getBoundingClientRect();
        const isChip = el.hasAttribute('data-day-chip');
        return {
          label: el.dataset.dayLabel ?? el.dataset.feedDay ?? '',
          isChip,
          top: rect.top,
          bottom: isChip ? rect.bottom : rect.top,
        };
      });
      const bubbleHeight = bubbleElRef.current?.offsetHeight || DEFAULT_BUBBLE_HEIGHT_PX;
      const state = resolveDayBubble(markers, viewport.getBoundingClientRect().top, {
        stickyOffsetPx: measureStickyOffsetPx(),
        bubbleHeightPx: bubbleHeight,
        alwaysShowTop: alwaysShowTopRef.current,
      });

      setHiddenChip(state.hiddenChipIndex !== -1 ? (nodes[state.hiddenChipIndex] ?? null) : null);
      pushOffsetRef.current = state.pushOffsetY;
      const gutterRight = Math.max(0, viewport.offsetWidth - viewport.clientWidth);
      gutterRightRef.current = gutterRight;
      if (bubbleElRef.current) {
        bubbleElRef.current.style.transform =
          state.pushOffsetY < 0 ? `translateY(${state.pushOffsetY}px)` : '';
        bubbleElRef.current.style.right = gutterRight > 0 ? `${gutterRight}px` : '';
      }
      setLabel(state.label);
    };

    const schedule = (): void => {
      if (frame !== 0) return;
      frame = requestAnimationFrame(measure);
    };
    measureRef.current = measure;

    // Первый замер сразу после коммита + повтор в rAF и страховка холодного маунта.
    measure();
    schedule();
    const initial = window.setTimeout(schedule, 350);
    viewport.addEventListener('scroll', schedule, { passive: true });

    const content =
      viewport.querySelector<HTMLElement>('[data-slot="message-scroller-content"]') ??
      viewport.firstElementChild;
    const resizeObserver =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    resizeObserver?.observe(viewport);
    if (content) resizeObserver?.observe(content);

    // Перестановка окна `useFeedWindow` меняет блоки при неизменной высоте
    // `content` — `ResizeObserver` молчит. Вызываем `measure` в микрозадаче
    // MutationObserver (до отрисовки текущего кадра), чтобы за плашкой не
    // мелькал свежевставленный чип на 1 кадр.
    const mutationObserver =
      typeof MutationObserver === 'undefined' || !content
        ? null
        : new MutationObserver(() => {
            if (frame !== 0) {
              cancelAnimationFrame(frame);
              frame = 0;
            }
            measure();
          });
    mutationObserver?.observe(content!, { childList: true, subtree: true });

    return () => {
      measureRef.current = () => undefined;
      window.clearTimeout(initial);
      viewport.removeEventListener('scroll', schedule);
      if (frame !== 0) cancelAnimationFrame(frame);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      setHiddenChip(null);
    };
  }, [viewportRef]);

  // Синхронный пересчёт до отрисовки при смене `alwaysShowTop` (началась или
  // завершилась догрузка, либо история дошла до начала `hasMore: true → false`).
  useLayoutEffect(() => {
    measureRef.current();
  }, [alwaysShowTop]);

  return { label, bubbleRef };
}

/**
 * Плашка с датой над лентой: декоративная, указатель не перехватывает.
 * При `loading={true}` сразу показывает слева от даты минималистичный круглый
 * спиннер (минимум 300 мс с плавным fade), не сдвигая чип даты с центра.
 */
export function DayBubble({
  viewportRef,
  loading = false,
  hasMore = false,
}: {
  viewportRef: RefObject<HTMLElement | null>;
  /** Идёт фоновая догрузка старой истории (`loadingOlder` из `useHistoryLoader`). */
  loading?: boolean;
  /** В истории выше ещё есть недогруженные сообщения (`nextCursor !== null`). */
  hasMore?: boolean;
}) {
  const showLoading = useLoadingSpinner(loading);
  const { label, bubbleRef } = useDayBubbleController(viewportRef, hasMore || showLoading);

  if (!label && !showLoading) return null;

  return (
    <div
      ref={bubbleRef}
      data-slot="day-bubble"
      aria-hidden="true"
      className="pointer-events-none absolute inset-x-0 top-2 z-10 flex justify-center px-3 will-change-transform"
    >
      {label ? (
        <span className="relative inline-flex items-center">
          <span
            data-slot="day-bubble-spinner"
            data-visible={showLoading ? 'true' : 'false'}
            className={cn(
              'absolute top-1/2 right-full mr-1.5 flex -translate-y-1/2 items-center justify-center rounded-full border border-border bg-card/90 p-1 text-muted-foreground shadow-none backdrop-blur-sm transition-opacity duration-150',
              showLoading ? 'opacity-100' : 'opacity-0',
            )}
          >
            <Loader2 className={cn('size-3.5', showLoading && 'animate-spin')} aria-hidden="true" />
          </span>
          <span className={DAY_PILL_CLASS}>{label}</span>
        </span>
      ) : (
        <span
          data-slot="day-bubble-spinner"
          data-visible="true"
          className="flex items-center justify-center rounded-full border border-border bg-card/90 p-1 text-muted-foreground shadow-none backdrop-blur-sm"
        >
          <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
        </span>
      )}
    </div>
  );
}
