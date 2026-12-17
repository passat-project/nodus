import { Loader2 } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { cn } from '@nodus/ui/lib/utils';

import { DAY_PILL_CLASS } from './day-chip.js';

/**
 * Плавающая дата над лентой (#997, модель Telegram): сверху по центру (`top-2`)
 * — капсула с датой видимой части переписки в том же стиле (`DAY_PILL_CLASS`),
 * что и инлайн-чипы дат (`DayChip`).
 *
 * Механика без мерцания, дублей, скачков и фоновых артефактов:
 * - **Без переключения на старте длинного чата:** первый `DayChip` лежит на
 *   `pt-2` (= `top-2`), а условие перехвата `top <= stickyTop + 0.5` включает
 *   его в `DayBubble` уже на `scrollTop = 0` — при прокрутке со старта вниз и
 *   обратно в DOM работает один и тот же чип без подмены. В короткой ленте
 *   (`top >> stickyTop`) `DayBubble` скрыт, виден только инлайн-чип над
 *   сообщениями.
 * - **Атомарный DOM-своп без React-ререндеров на скролле:** текст даты,
 *   видимость плашки, скрытие перекрытого инлайн-чипа (`visibility: hidden`),
 *   выталкивание при смене дня (`translateY`) и правый вычет скроллбара
 *   (`offsetWidth - clientWidth`) обновляются синхронно в одной функции до
 *   отрисовки кадра — не бывает кадра, где оба чипа скрыты или видны разом.
 * - **Нет ложного чипа на границе пакета:** пока `hasMore === true`, хосты не
 *   рендерят инлайн `DayChip` над `runIndex === 0`, а `DayBubble` держит дату
 *   самого верхнего блока (`alwaysShowTop`).
 * - **Окно ленты (#1134):** `MutationObserver` на `content` зовёт `measure()`
 *   в микрозадаче до paint (когда `ResizeObserver` молчит при неизменной высоте).
 * - **Спиннер догрузки (`loading`):** появляется сразу слева от чипа даты
 *   (`right-full mr-1.5`, вне потока) и держится минимум 300 мс с плавным fade.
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
    /** Показывать дату самого верхнего маркера даже когда он ниже линии `top-2`:
     *  используется при `hasMore === true` (граница пакета без инлайн-чипа)
     *  и во время показа спиннера загрузки. */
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
    // `<= stickyTop + 0.5`: первый чип длинного чата на `scrollTop = 0` уже
    // лежит на линии `top-2` и сразу ведётся плашкой — без подмены при старте скролла.
    if (marker.top <= stickyTop + STICKY_EPSILON_PX) {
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
 * Плавная видимость спиннера загрузки: включается сразу при `loading === true`
 * и держится минимум `MIN_SPINNER_VISIBLE_MS`, исключая 1-кадровые вспышки.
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

/** DOM-ссылки плашки для атомарного обновления без React-ререндеров на скролле. */
interface BubbleDomRefs {
  root: RefObject<HTMLDivElement | null>;
  pillWrap: RefObject<HTMLSpanElement | null>;
  pillText: RefObject<HTMLSpanElement | null>;
  soloSpinner: RefObject<HTMLSpanElement | null>;
}

/** Применить рассчитанное состояние плавающей даты синхронно в одном тике до paint. */
function syncBubbleDom(
  refs: BubbleDomRefs,
  state: DayBubbleState,
  gutterRight: number,
  showLoading: boolean,
): void {
  const root = refs.root.current;
  const pillWrap = refs.pillWrap.current;
  const pillText = refs.pillText.current;
  const soloSpinner = refs.soloSpinner.current;
  if (!root || !pillWrap || !pillText || !soloSpinner) return;

  const hasLabel = state.label !== null;
  const visible = hasLabel || showLoading;
  pillText.textContent = state.label ?? '';
  pillWrap.hidden = !hasLabel;
  soloSpinner.hidden = hasLabel || !showLoading;
  root.style.visibility = visible ? 'visible' : 'hidden';
  root.style.transform = state.pushOffsetY < 0 ? `translateY(${state.pushOffsetY}px)` : '';
  root.style.right = gutterRight > 0 ? `${gutterRight}px` : '';
}

/** Наблюдение за плавающей датой и атомарный DOM-своп с инлайн-чипами. */
function useDayBubbleSync(
  viewportRef: RefObject<HTMLElement | null>,
  refs: BubbleDomRefs,
  hasMore: boolean,
  showLoading: boolean,
): void {
  const hiddenChipRef = useRef<HTMLElement | null>(null);
  const alwaysShowTopRef = useRef(hasMore || showLoading);
  alwaysShowTopRef.current = hasMore || showLoading;
  const showLoadingRef = useRef(showLoading);
  showLoadingRef.current = showLoading;
  const measureRef = useRef<() => void>(() => undefined);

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
      const bubbleHeight = refs.root.current?.offsetHeight || DEFAULT_BUBBLE_HEIGHT_PX;
      const state = resolveDayBubble(markers, viewport.getBoundingClientRect().top, {
        stickyOffsetPx: measureStickyOffsetPx(),
        bubbleHeightPx: bubbleHeight,
        alwaysShowTop: alwaysShowTopRef.current,
      });
      const gutterRight = Math.max(0, viewport.offsetWidth - viewport.clientWidth);

      // Атомарно в одном JS-блоке до paint: ставим текст/видимость плашки и
      // переключаем видимость перекрытого инлайн-чипа — мерцания быть не может.
      syncBubbleDom(refs, state, gutterRight, showLoadingRef.current);
      setHiddenChip(state.hiddenChipIndex !== -1 ? (nodes[state.hiddenChipIndex] ?? null) : null);
    };

    const schedule = (): void => {
      if (frame !== 0) return;
      frame = requestAnimationFrame(measure);
    };
    measureRef.current = measure;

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
    // `content` — вызываем `measure` в микрозадаче до paint.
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
  }, [refs, viewportRef]);

  useLayoutEffect(() => {
    measureRef.current();
  }, [hasMore, showLoading]);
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
  const rootRef = useRef<HTMLDivElement | null>(null);
  const pillWrapRef = useRef<HTMLSpanElement | null>(null);
  const pillTextRef = useRef<HTMLSpanElement | null>(null);
  const soloSpinnerRef = useRef<HTMLSpanElement | null>(null);
  const refs = useRef<BubbleDomRefs>({
    root: rootRef,
    pillWrap: pillWrapRef,
    pillText: pillTextRef,
    soloSpinner: soloSpinnerRef,
  }).current;

  useDayBubbleSync(viewportRef, refs, hasMore, showLoading);

  return (
    <div
      ref={rootRef}
      data-slot="day-bubble"
      aria-hidden="true"
      style={{ visibility: 'hidden' }}
      className="pointer-events-none absolute inset-x-0 top-2 z-10 flex justify-center px-3 will-change-transform"
    >
      <span ref={pillWrapRef} hidden className="relative inline-flex items-center">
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
        <span ref={pillTextRef} data-day-pill="" className={DAY_PILL_CLASS} />
      </span>
      <span
        ref={soloSpinnerRef}
        hidden
        data-slot="day-bubble-spinner-solo"
        data-visible={showLoading ? 'true' : 'false'}
        className="flex items-center justify-center rounded-full border border-border bg-card/90 p-1 text-muted-foreground shadow-none backdrop-blur-sm"
      >
        <Loader2 className={cn('size-3.5', showLoading && 'animate-spin')} aria-hidden="true" />
      </span>
    </div>
  );
}
