import { Loader2 } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

/**
 * Плавающая дата над лентой (#997, модель Telegram): сверху по центру (`top-2`)
 * — полупрозрачная капсула с датой видимой части переписки.
 *
 * Механика без дублей, скачков и наездов:
 * - **Прилипание на линии `top-2`:** как только инлайн-чип (`DayChip`) доезжает
 *   до позиции плавающей плашки (`stickyTop`), `DayBubble` перехватывает его
 *   дату ровно в той же точке (размер капсулы совпадает с `DayChip`), а сам
 *   инлайн-чип скрывается (`visibility: hidden`), пока не уедет целиком за
 *   верхнюю кромку вьюпорта — ни срезанного слова у потолка, ни дублирования.
 * - **Выталкивание (push-up) при смене дня:** когда снизу к плавающей плашке
 *   подъезжает чип следующего дня, плашка плавно сдвигается вверх через
 *   `transform: translateY(...)` без React-ререндеров на каждый пиксель, не
 *   допуская перекрытия двух дат.
 * - **Окно ленты (#1134):** в DOM только блоки у экрана — внутри длинного дня
 *   чип уходит за окно, дату держат маркеры `[data-feed-day]` на блоках. За
 *   перестановками окна (когда высота `content` не меняется и `ResizeObserver`
 *   молчит) следит `MutationObserver` (`childList`, `subtree`).
 * - **Индикатор догрузки (`loading`):** на быстрых подгрузках (< 150 мс) не
 *   мигает (как в Telegram); если загрузка заметно ждёт, слева от чипа даты
 *   появляется минималистичный круглый спиннер вне потока (`right-full`), не
 *   сдвигая сам чип ни на пиксель.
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
/** Задержка показа спиннера (мс): быстрые локальные догрузки не мигают. */
export const LOADING_SPINNER_DELAY_MS = 150;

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
    /** При долгой догрузке у самого верха (`scrollTop = 0`) перехватить верхний
     *  видимый инлайн-чип, чтобы показать спиннер слева без скачка и дубля. */
    pinFirstChip?: boolean;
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
    if (options.pinFirstChip && nextChip !== null && nextChip.top <= pushLimit) {
      return { label: nextChip.label, hiddenChipIndex: nextChipIndex, pushOffsetY: 0 };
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

/** Отложенный флаг показа спиннера: быстрая подгрузка не мигает. */
function useDelayedLoading(loading: boolean): boolean {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!loading) {
      setVisible(false);
      return;
    }
    const timer = window.setTimeout(() => setVisible(true), LOADING_SPINNER_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [loading]);
  return visible;
}

/** Наблюдение за плавающей датой и императивная синхронизация выталкивания/скрытия чипа. */
function useDayBubbleController(
  viewportRef: RefObject<HTMLElement | null>,
  pinFirstChip: boolean,
): { label: string | null; bubbleRef: (el: HTMLDivElement | null) => void } {
  const [label, setLabel] = useState<string | null>(null);
  const bubbleElRef = useRef<HTMLDivElement | null>(null);
  const hiddenChipRef = useRef<HTMLElement | null>(null);
  const pushOffsetRef = useRef(0);
  const pinFirstRef = useRef(pinFirstChip);
  pinFirstRef.current = pinFirstChip;
  const measureRef = useRef<() => void>(() => undefined);

  /** Привязать DOM-узел плашки и сразу применить актуальный сдвиг выталкивания. */
  const bubbleRef = useCallback((el: HTMLDivElement | null) => {
    bubbleElRef.current = el;
    if (el) {
      el.style.transform =
        pushOffsetRef.current < 0 ? `translateY(${pushOffsetRef.current}px)` : '';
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
        pinFirstChip: pinFirstRef.current,
      });

      setHiddenChip(state.hiddenChipIndex !== -1 ? (nodes[state.hiddenChipIndex] ?? null) : null);
      pushOffsetRef.current = state.pushOffsetY;
      if (bubbleElRef.current) {
        bubbleElRef.current.style.transform =
          state.pushOffsetY < 0 ? `translateY(${state.pushOffsetY}px)` : '';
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
    // `content` — `ResizeObserver` молчит, поэтому пересчитываем по `childList`.
    const mutationObserver =
      typeof MutationObserver === 'undefined' || !content ? null : new MutationObserver(schedule);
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

  // Переход `pinFirstChip` (началась/закончилась долгая догрузка у `scrollTop = 0`)
  // синхронно пересчитывает состояние до отрисовки — спиннер сразу встаёт слева
  // от чипа даты без однокадрового мелькания в центре.
  useLayoutEffect(() => {
    measureRef.current();
  }, [pinFirstChip]);

  return { label, bubbleRef };
}

/**
 * Плашка с датой над лентой: декоративная, указатель не перехватывает.
 * При `loading={true}` (после паузы 150 мс) показывает слева от даты
 * минималистичный круглый спиннер, не сдвигая саму дату с центра.
 */
export function DayBubble({
  viewportRef,
  loading = false,
}: {
  viewportRef: RefObject<HTMLElement | null>;
  /** Идёт фоновая догрузка старой истории (`loadingOlder` из `useHistoryLoader`). */
  loading?: boolean;
}) {
  const showLoading = useDelayedLoading(loading);
  const { label, bubbleRef } = useDayBubbleController(viewportRef, showLoading);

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
          {showLoading ? (
            <span
              data-slot="day-bubble-spinner"
              className="absolute top-1/2 right-full mr-1.5 flex -translate-y-1/2 items-center justify-center rounded-full border border-border bg-card/90 p-1 text-muted-foreground shadow-none backdrop-blur-sm"
            >
              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
            </span>
          ) : null}
          <span className="rounded-full border border-border bg-card/90 px-2.5 py-0.5 font-mono text-label-sm tracking-wide text-muted-foreground uppercase shadow-none backdrop-blur-sm">
            {label}
          </span>
        </span>
      ) : (
        <span
          data-slot="day-bubble-spinner"
          className="flex items-center justify-center rounded-full border border-border bg-card/90 p-1 text-muted-foreground shadow-none backdrop-blur-sm"
        >
          <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
        </span>
      )}
    </div>
  );
}
