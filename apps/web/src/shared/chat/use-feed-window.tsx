import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefCallback,
  type RefObject,
} from 'react';
import { flushSync } from 'react-dom';

import {
  buildOffsets,
  bottomSpacerHeight,
  EMPTY_RANGE,
  type FeedWindowRange,
  remapRange,
  tailRange,
  topSpacerHeight,
  visibleRange,
  windowAround,
  windowAroundBlock,
  windowSlack,
} from './feed-window-core.js';

/**
 * Окно ленты (#1134, #1133): в DOM живут только блоки у экрана с запасом,
 * скрытые блоки заменяют распорки точной высоты. Одна механика держит
 * геометрию ленты — и тем самым место читателя:
 *
 * - **Один хозяин прокрутки.** Браузерное якорение у скроллера ленты выключено
 *   (`overflow-anchor: none`, класс `[overflow-anchor:none]` на вьюпорте).
 *   Chromium применяет свою компенсацию СИНХРОННО в принудительном layout;
 *   ручная правка поверх даёт двойной сдвиг — отброс на страницу вниз при
 *   каждой догрузке (стенд на Chromium 156, #1133: 4 вставки из 4). Здесь
 *   компенсация ровно одна.
 * - **Якорь — первый видимый ряд.** После КАЖДОГО изменения геометрии
 *   (коммит React, рост строки, перестановка окна, догрузка страницы)
 *   `scrollTop` сдвигается на разность смещений якоря в старой и новой
 *   таблице высот — до отрисовки кадра. Строк выше якоря это касается, строк
 *   ниже — нет. Строк в DOM на экране нет (быстрый прокрут за окно,
 *   бегунок) — якорем служит блок у верхнего края экрана по таблице.
 *   Сдвиг идёт ПОСЛЕ распорок: браузер режет `scrollTop` по текущей высоте
 *   прокрутки — сдвиг на только что догруженную страницу обрезался бы, пока
 *   распорка не выросла.
 * - **Измерения, не оценки.** Высота каждого отрисованного блока меряется по
 *   живому rect и запоминается (переживает размонтирование блока и ленты).
 *   Оценкой живёт только то, что не мерилось; оценку блок получает один раз
 *   и держит до измерения — средняя высота не дёргает ещё не измеренные
 *   блоки. Ошибка оценки гасится компенсацией, когда блок входит в окно и
 *   измеряется. Низ ленты всегда настоящий — оценочной пустоты под
 *   «Просмотрено» не бывает (баг 26.09, `6a6350a12`).
 * - **Прыжок к цели вне окна** — мгновенный (`reveal`): окно переставляется
 *   к блоку цели, и только затем вызывающий меряет строку и скроллит —
 *   точно с первого раза. Плавный перелёт (`scrollTarget` + `afterScroll`)
 *   ведёт таблица высот, а окно каждый кадр следует за экраном — перелёт
 *   остаётся видимым движением на любое расстояние, без телепорта.
 *
 * Распорка высотой 0 стоит с отрицательным отступом: она не добавляет лишний
 * зазор колонки — геометрия окна и полной ленты совпадают до пикселя.
 *
 * >300 строк — обоснование (I5): окно ленты — одна механика (таблица высот,
 * якорь, распорки, прыжок); разносить её по файлам значило бы разнести и
 * инвариант «компенсация ровно одна». Чистая математика вынесена в
 * feed-window-core.ts.
 */

export interface FeedBlock {
  /** Стабильный ключ блока (серия — id первого сообщения серии). */
  key: string;
  /** Содержимое блока — то, что хост рендерил бы в ленте напрямую. */
  node: ReactNode;
  /** id сообщений блока — поиск блока по сообщению (прыжки, место чтения). */
  messageIds?: readonly string[];
  /** Метка дня блока (formatDayLabel первого сообщения) — плавающая дата
   *  ленты (day-bubble.tsx): внутри длинного дня чип уходит за окно. */
  day?: string;
}

export interface FeedWindowApi {
  /**
   * Строка сообщения должна быть в DOM: блок вне окна — окно переставляется к
   * нему, `onReady` зовётся строкой, когда она смонтирована (до отрисовки).
   * false — сообщения в ленте нет, `onReady` не зовётся.
   */
  reveal(messageId: string, onReady: (row: HTMLElement) => void): boolean;

  /**
   * scrollTop, ставящий строку сообщения по выравниванию (кламп [0, max]), —
   * по таблице высот, даже когда строка вне окна DOM: цель плавного перелёта
   * (scroll-jump.ts, `flight`), окно следует за экраном (`afterScroll`).
   * null — сообщения в ленте нет.
   */
  scrollTarget(
    messageId: string,
    options: { align: 'start' | 'center'; margin?: number },
  ): number | null;

  /**
   * Программный скролл сменён ВНЕ события прокрутки (анимация перелёта): окно
   * переставляется к экрану немедленно, тем же кадром — событие прокрутки
   * опаздывает на кадр, и на быстром перелёте мелькает распорка. Вызывать
   * вне рендера и эффектов React (rAF анимации).
   */
  afterScroll(): void;
}

interface Anchor {
  blockKey: string;
  rowId: string | null;
  /** Верх блока от начала списка блоков по таблице высот на момент снятия (px). */
  blockOffset: number;
  /** Верх ряда внутри блока (px); 0 у блочного якоря. */
  inner: number;
}

interface Snapshot {
  offsets: Float64Array;
  /** Верх списка блоков в координатах прокрутки: шапка колонки над первым
   *  блоком (отступ, сентинел, зазор). */
  header: number;
  anchor: Anchor | null;
}

/** Память высот одной ленты: измеренные и назначенные оценки — по ключу блока. */
interface HeightMemory {
  measured: Map<string, number>;
  estimated: Map<string, number>;
}

/** Запас окна за краями экрана (px): больше зоны предзапроса истории
 *  (HISTORY_TRIGGER_PX = 600) — когда сентинел входит в зону, окно уже
 *  доходит до верха списка, и догруженная страница встаёт в DOM сразу. */
export const FEED_OVERSCAN_MIN_PX = 900;
/** Стартовое окно до первых измерений — лента открывается снизу. */
const TAIL_BLOCKS = 150;
/** Потолок окна в блоках — страховка от вырожденных блоков нулевой высоты. */
const MAX_WINDOW_BLOCKS = 400;
/** Оценка высоты блока до первых измерений (px). */
const INITIAL_ESTIMATE_PX = 64;
/** Нижняя граница оценки высоты блока (px). */
const MIN_ESTIMATE_PX = 24;
/** Меньше — шум субпиксельного округления. */
const SHIFT_EPSILON_PX = 0.01;
/** Память высот: столько лент переживают размонтирование с измерениями. */
const HEIGHT_MEMORY_SCOPES = 32;
const heightMemories = new Map<string, HeightMemory>();

function heightMemory(scope: string): HeightMemory {
  let memory = heightMemories.get(scope);
  if (memory) heightMemories.delete(scope);
  memory ??= { measured: new Map(), estimated: new Map() };
  heightMemories.set(scope, memory);
  while (heightMemories.size > HEIGHT_MEMORY_SCOPES) {
    const oldest = heightMemories.keys().next().value;
    if (oldest === undefined) break;
    heightMemories.delete(oldest);
  }
  return memory;
}

function sameRange(a: FeedWindowRange, b: FeedWindowRange): boolean {
  return a.start === b.start && a.end === b.end;
}

function sameKeys(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function clampWindow(range: FeedWindowRange): FeedWindowRange {
  return range.end - range.start <= MAX_WINDOW_BLOCKS
    ? range
    : { start: range.start, end: range.start + MAX_WINDOW_BLOCKS };
}

function setSpacer(el: HTMLElement | null, height: number, gap: number): void {
  if (!el) return;
  el.style.height = `${height}px`;
  el.style.marginTop = height > 0 ? '0px' : `${-gap}px`;
}

export function useFeedWindow({
  scope,
  blocks,
  gap = 12,
  viewportRef,
}: {
  /** Ключ памяти высот (беседа/тред) — измерения переживают переключение. */
  scope: string;
  blocks: readonly FeedBlock[];
  /** Межблочный зазор колонки (px). */
  gap?: number;
  viewportRef: RefObject<HTMLElement | null>;
}): {
  range: FeedWindowRange;
  blockRef: (key: string) => RefCallback<HTMLDivElement>;
  topSpacerRef: RefObject<HTMLDivElement | null>;
  bottomSpacerRef: RefObject<HTMLDivElement | null>;
  api: FeedWindowApi;
} {
  const keys = useMemo(() => blocks.map((block) => block.key), [blocks]);
  const keyIndex = useMemo(() => new Map(keys.map((key, i) => [key, i])), [keys]);
  const blockOfMessage = useMemo(() => {
    const map = new Map<string, string>();
    for (const block of blocks) for (const id of block.messageIds ?? []) map.set(id, block.key);
    return map;
  }, [blocks]);

  // Список блоков изменился (догрузка, входящие, пересборка серий): окно
  // переносится на новый список по ключам ПРЯМО В РЕНДЕРЕ — React сразу
  // рисует нужные блоки, без промежуточного коммита с чужими.
  const [list, setList] = useState(() => ({
    keys,
    range: tailRange(TAIL_BLOCKS, keys.length),
  }));
  if (list.keys !== keys && !sameKeys(list.keys, keys)) {
    setList({
      keys,
      range: remapRange(list.range, list.keys, keys, (id) => blockOfMessage.get(id), TAIL_BLOCKS),
    });
  }
  const range = list.keys === keys ? list.range : EMPTY_RANGE;

  const blockEls = useRef(new Map<string, HTMLElement>());
  const refCallbacks = useRef(new Map<string, RefCallback<HTMLDivElement>>());
  const observed = useRef(new Map<string, HTMLElement>());
  const resizeObserver = useRef<ResizeObserver | null>(null);
  const topSpacerRef = useRef<HTMLDivElement | null>(null);
  const bottomSpacerRef = useRef<HTMLDivElement | null>(null);
  const snapshot = useRef<Snapshot | null>(null);
  const estimate = useRef(INITIAL_ESTIMATE_PX);
  const pendingReveal = useRef<{ messageId: string; onReady: (row: HTMLElement) => void } | null>(
    null,
  );
  const latest = useRef({ blocks, keys, keyIndex, blockOfMessage, range, gap, scope });
  latest.current = { blocks, keys, keyIndex, blockOfMessage, range, gap, scope };

  const overscan = useCallback((): number => {
    const viewport = viewportRef.current;
    return Math.max(FEED_OVERSCAN_MIN_PX, (viewport?.clientHeight ?? 0) * 1.5);
  }, [viewportRef]);

  /**
   * Якорь по живой геометрии — что держим на экране: первый видимый ряд (низ
   * ниже верхнего края экрана); строк окна на экране нет — блок у верхнего
   * края экрана по таблице высот.
   */
  const captureAnchor = useCallback(
    (offsets: Float64Array, header: number): Anchor | null => {
      const viewport = viewportRef.current;
      const { keys, range, gap } = latest.current;
      if (!viewport || range.start >= range.end) return null;
      const edge = viewport.getBoundingClientRect().top;
      for (let i = range.start; i < range.end; i++) {
        const key = keys[i] ?? '';
        const el = blockEls.current.get(key);
        if (!el) continue;
        const blockTop = el.getBoundingClientRect().top;
        if (blockTop > edge) break; // окно целиком ниже экрана — якорь по таблице
        for (const row of el.querySelectorAll<HTMLElement>('[data-message-id]')) {
          if (row.getBoundingClientRect().bottom > edge) {
            return {
              blockKey: key,
              rowId: row.dataset.messageId ?? null,
              blockOffset: offsets[i] ?? 0,
              inner: row.getBoundingClientRect().top - blockTop,
            };
          }
        }
      }
      const top = viewport.scrollTop - header;
      const start = visibleRange(offsets, gap, top, 1).start;
      const key = keys[start];
      if (key === undefined) return null;
      return { blockKey: key, rowId: null, blockOffset: offsets[start] ?? 0, inner: 0 };
    },
    [viewportRef],
  );

  /** Переснять якорь по живой прокрутке: прыжок или прокрутка увели экран от
   *  прежнего якоря — сдвиг против него правил бы чужой район ленты. */
  const settle = useCallback((): void => {
    const current = snapshot.current;
    if (!current) return;
    snapshot.current = { ...current, anchor: captureAnchor(current.offsets, current.header) };
  }, [captureAnchor]);

  /** Экран у края окна ближе половины запаса — окно пошире; null — окно держит. */
  const nextWindow = useCallback((): FeedWindowRange | null => {
    const viewport = viewportRef.current;
    const { blocks, range, gap } = latest.current;
    const current = snapshot.current;
    if (!viewport || blocks.length === 0) return null;
    if (!current || current.offsets.length !== blocks.length + 1) return null;
    const { offsets, header } = current;
    // Верхний край экрана в координатах таблицы блоков.
    const top = viewport.scrollTop - header;
    const slack = windowSlack(
      offsets,
      range,
      visibleRange(offsets, gap, top, viewport.clientHeight),
    );
    const reserve = overscan() / 2;
    if (slack.top >= reserve && slack.bottom >= reserve) return null;
    const next = clampWindow(windowAround(offsets, gap, top, viewport.clientHeight, overscan()));
    return sameRange(next, range) ? null : next;
  }, [overscan, viewportRef]);

  /** Один проход геометрии: измерить → распорки → удержать якорь → новый якорь. */
  const sync = useCallback((): void => {
    const viewport = viewportRef.current;
    const { blocks, keys, keyIndex, blockOfMessage, range, gap, scope } = latest.current;
    if (!viewport) return;
    const count = blocks.length;
    if (count === 0 || range.start >= range.end) {
      snapshot.current = null;
      return;
    }
    // 1. Таблица высот: измерить отрисованные → память; остальное — память
    //    либо оценка, назначенная один раз и живущая до измерения.
    const memory = heightMemory(scope);
    let measured = 0;
    let sum = 0;
    for (let i = range.start; i < range.end; i++) {
      const key = keys[i] ?? '';
      const el = blockEls.current.get(key);
      if (!el) continue;
      const height = el.getBoundingClientRect().height;
      memory.measured.set(key, height);
      memory.estimated.delete(key);
      measured += 1;
      sum += height;
    }
    if (measured > 0) estimate.current = Math.max(MIN_ESTIMATE_PX, sum / measured);
    const heights = new Float64Array(count);
    for (let i = 0; i < count; i++) {
      const key = keys[i] ?? '';
      let height = memory.measured.get(key);
      if (height === undefined) {
        height = memory.estimated.get(key) ?? estimate.current;
        memory.estimated.set(key, height);
      }
      heights[i] = height;
    }
    const offsets = buildOffsets(heights, gap);

    // 2. Распорки — точная высота скрытых блоков. ДО сдвига якоря: браузер
    //    режет scrollTop по ТЕКУЩЕЙ высоте прокрутки — сдвиг на только что
    //    догруженную страницу обрезался бы, пока распорка не выросла.
    setSpacer(topSpacerRef.current, topSpacerHeight(offsets, range.start, gap), gap);
    setSpacer(bottomSpacerRef.current, bottomSpacerHeight(offsets, range.end, gap), gap);

    // Шапка колонки над первым блоком — по живой геометрии (распорки на месте).
    let header = snapshot.current?.header ?? 0;
    for (let i = range.start; i < range.end; i++) {
      const el = blockEls.current.get(keys[i] ?? '');
      if (!el) continue;
      header = el.getBoundingClientRect().top + viewport.scrollTop - (offsets[i] ?? 0);
      break;
    }

    // 3. Удержать якорь: блок якоря мог пересобраться (серия слилась) — ищем
    //    его и по ключу, и по сообщению ряда. Блок скрыт за окном — держим
    //    его верх по таблице, внутреннее смещение ряда считаем прежним.
    const anchor = snapshot.current?.anchor;
    if (anchor) {
      const key = keyIndex.has(anchor.blockKey)
        ? anchor.blockKey
        : (blockOfMessage.get(anchor.rowId ?? '') ?? anchor.blockKey);
      const index = keyIndex.get(key);
      if (index !== undefined) {
        let inner = anchor.inner;
        const el = blockEls.current.get(key);
        const row =
          el && anchor.rowId
            ? el.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(anchor.rowId)}"]`)
            : null;
        if (el && row) inner = row.getBoundingClientRect().top - el.getBoundingClientRect().top;
        const shift = (offsets[index] ?? 0) + inner - anchor.blockOffset - anchor.inner;
        if (Math.abs(shift) > SHIFT_EPSILON_PX) viewport.scrollTop += shift;
      }
    }

    // 4. Новый якорь — по живой геометрии.
    snapshot.current = { offsets, header, anchor: captureAnchor(offsets, header) };
  }, [captureAnchor, viewportRef]);

  const reveal = useCallback(
    (messageId: string, onReady: (row: HTMLElement) => void): boolean => {
      const viewport = viewportRef.current;
      const key = latest.current.blockOfMessage.get(messageId);
      const index = key ? latest.current.keyIndex.get(key) : undefined;
      if (!viewport || !key || index === undefined) return false;
      const row = viewport.querySelector<HTMLElement>(
        `[data-message-id="${CSS.escape(messageId)}"]`,
      );
      if (row) {
        onReady(row);
        settle();
        return true;
      }
      const { blocks, keys, range, gap } = latest.current;
      const offsets =
        snapshot.current?.offsets ??
        buildOffsets(
          blocks.map(() => estimate.current),
          gap,
        );
      const next = clampWindow(windowAroundBlock(offsets, gap, index, overscan()));
      if (sameRange(next, range)) return false; // блок отрисован, строки в нём нет
      pendingReveal.current = { messageId, onReady };
      setList({ keys, range: next });
      return true;
    },
    [overscan, settle, viewportRef],
  );
  /** Экран ушёл от окна — переставить окно к экрану синхронно, до отрисовки. */
  const moveWindow = useCallback((): void => {
    const next = nextWindow();
    if (next) flushSync(() => setList({ keys: latest.current.keys, range: next }));
  }, [nextWindow]);

  /** Якорь — под живым краем экрана, окно — вокруг экрана (программный скролл). */
  const afterScroll = useCallback((): void => {
    settle();
    moveWindow();
  }, [moveWindow, settle]);

  const scrollTarget = useCallback(
    (messageId: string, options: { align: 'start' | 'center'; margin?: number }): number | null => {
      const viewport = viewportRef.current;
      const { blocks, blockOfMessage, keyIndex, gap } = latest.current;
      const key = blockOfMessage.get(messageId);
      const index = key ? keyIndex.get(key) : undefined;
      if (!viewport || index === undefined) return null;
      // Смещение ряда внутри блока и его высота — по живому элементу, если
      // блок отрисован; скрытый блок начинается неточно (оценка высоты).
      let inner = 0;
      let height = 0;
      const el = key ? blockEls.current.get(key) : undefined;
      const row = el?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(messageId)}"]`);
      if (el && row) {
        inner = row.getBoundingClientRect().top - el.getBoundingClientRect().top;
        height = row.getBoundingClientRect().height;
      }
      const current = snapshot.current;
      const fresh = current !== null && current.offsets.length === blocks.length + 1;
      const offsets = fresh
        ? current.offsets
        : buildOffsets(
            blocks.map(() => estimate.current),
            gap,
          );
      const rowTop = (offsets[index] ?? 0) + inner + (fresh ? current.header : 0);
      const desired =
        options.align === 'start'
          ? rowTop - (options.margin ?? 0)
          : rowTop - (viewport.clientHeight - height) / 2;
      const max = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
      return Math.min(Math.max(desired, 0), max);
    },
    [viewportRef],
  );

  const api = useMemo(
    () => ({ reveal, scrollTarget, afterScroll }),
    [afterScroll, reveal, scrollTarget],
  );

  const blockRef = useCallback((key: string): RefCallback<HTMLDivElement> => {
    let callback = refCallbacks.current.get(key);
    if (!callback) {
      callback = (element) => {
        if (element) blockEls.current.set(key, element);
        else blockEls.current.delete(key);
      };
      refCallbacks.current.set(key, callback);
    }
    return callback;
  }, []);

  // После КАЖДОГО коммита, до отрисовки: таблица прошлого прохода — «до
  // изменения», считаем сдвиг против неё. Здесь же — исполнение прыжка.
  useLayoutEffect(() => {
    sync();
    const pending = pendingReveal.current;
    if (!pending) return;
    const row = viewportRef.current?.querySelector<HTMLElement>(
      `[data-message-id="${CSS.escape(pending.messageId)}"]`,
    );
    if (row) {
      pendingReveal.current = null;
      pending.onReady(row);
      settle();
    }
  });

  // Рост строк (картинки, превью, шрифт, ширина колонки) — после раскладки, до
  // отрисовки кадра; окно при необходимости переставляется в том же кадре.
  useLayoutEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      sync();
      moveWindow();
    });
    resizeObserver.current = observer;
    return () => {
      observer.disconnect();
      resizeObserver.current = null;
    };
  }, [moveWindow, sync]);
  useLayoutEffect(() => {
    const observer = resizeObserver.current;
    if (!observer) return;
    const mounted = new Set<string>();
    for (let i = range.start; i < range.end; i++) {
      const key = keys[i] ?? '';
      const el = blockEls.current.get(key);
      if (!el) continue;
      mounted.add(key);
      if (!observed.current.has(key)) {
        observer.observe(el);
        observed.current.set(key, el);
      }
    }
    for (const [key, el] of observed.current) {
      if (mounted.has(key)) continue;
      observer.unobserve(el);
      observed.current.delete(key);
    }
  });

  // Прокрутка: якорь — под живым краем экрана (первый видимый ряд мог
  // смениться); экран подошёл к краю окна — окно переставляется СИНХРОННО в
  // том же кадре, до отрисовки (иначе мелькает распорка).
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    let frame = 0;
    const onScroll = (): void => {
      settle();
      if (frame !== 0) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        afterScroll();
      });
    };
    viewport.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      viewport.removeEventListener('scroll', onScroll);
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, [afterScroll, settle, viewportRef]);

  return { range, blockRef, topSpacerRef, bottomSpacerRef, api };
}

/**
 * Распорки и блоки окна — вставляется в колонку ленты между сентинелом и
 * меткой просмотров. Обёртка блока повторяет зазор колонки: дата-чип и серия
 * внутри блока разнесены на тот же `gap`, что и блоки между собой.
 */
export function FeedWindowBlocks({
  window,
  blocks,
  gap = 12,
}: {
  window: ReturnType<typeof useFeedWindow>;
  blocks: readonly FeedBlock[];
  gap?: number;
}) {
  return (
    <>
      <div ref={window.topSpacerRef} data-feed-spacer="top" aria-hidden />
      {blocks.slice(window.range.start, window.range.end).map((block) => (
        <div
          key={block.key}
          data-feed-block={block.key}
          data-feed-day={block.day}
          ref={window.blockRef(block.key)}
          className="flex min-w-0 flex-col"
          style={{ gap }}
        >
          {block.node}
        </div>
      ))}
      <div ref={window.bottomSpacerRef} data-feed-spacer="bottom" aria-hidden />
    </>
  );
}
