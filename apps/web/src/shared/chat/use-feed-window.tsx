import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefCallback,
  type RefObject,
} from 'react';

import { flushSync } from 'react-dom';

import { applySpacer, type FeedWindowView, type WindowState } from './feed-window-blocks.js';
import {
  clampWindow,
  EMPTY_RANGE,
  type FeedWindowRange,
  remapRange,
  sameRange,
  spacerPair,
  tailRange,
  visibleRange,
  windowAround,
  windowSlack,
} from './feed-window-core.js';
import {
  anchorShift,
  captureAnchor,
  measureBlocks,
  measureHeader,
  rowIn,
  SHIFT_EPSILON_PX,
  type FeedAnchor,
  type FeedSnapshot,
} from './feed-window-geometry.js';
import {
  averageBlockHeight,
  MIN_ESTIMATE_PX,
  peekHeightMemory,
  predictOffsets,
} from './feed-window-heights.js';
import { createFeedNavigation, type PendingReveal } from './feed-window-navigation.js';
import type { FeedBlock, FeedList, FeedWindowApi } from './feed-window-types.js';

export type { FeedBlock, FeedWindowApi } from './feed-window-types.js';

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
 * - **Измерения, не оценки** (feed-window-heights.ts): высота отрисованного
 *   блока меряется по живому rect и запоминается; ошибку оценки гасит
 *   компенсация, когда блок входит в окно и измеряется. Низ ленты всегда
 *   настоящий — оценочной пустоты под «Просмотрено» не бывает (баг 26.09).
 * - **Распорки меняются в одном коммите с блоками.** Убранные блоки
 *   заменяются распоркой ТЕМ ЖЕ изменением DOM: между правкой блоков и
 *   правкой распорки любой читатель геометрии (чужой layout-эффект) заставляет
 *   браузер посчитать раскладку с провалившейся высотой прокрутки — и Chromium
 *   обрезает `scrollTop` до нового максимума мимо всяких записей в `scrollTop`
 *   (5 548 → 1 188 за кадр, трасса на Chromium 156). Окно коммитится вместе
 *   с распорками, предсказанными по последней таблице; проход геометрии лишь
 *   уточняет их по измерениям.
 * - **Зазор колонки — из раскладки.** Масштаб интерфейса меняет rem (`gap-3` —
 *   это 12…15 px); число из пропов промахивалось на 3 px с блока, и высота
 *   прокрутки «дышала» при перестановке окна.
 * - **Прыжок к цели вне окна** — мгновенный (`reveal`): окно переставляется к
 *   блоку цели, и только затем вызывающий меряет строку и скроллит — точно с
 *   первого раза. Плавный перелёт (`scrollTarget` + `afterScroll`) ведёт
 *   таблица высот, а окно каждый кадр следует за экраном — перелёт остаётся
 *   видимым движением на любое расстояние, без телепорта.
 *
 * Строение: чистая математика — feed-window-core.ts, память высот —
 * feed-window-heights.ts, шаги прохода геометрии — feed-window-geometry.ts,
 * окно по цели — feed-window-navigation.ts, отрисовка распорок —
 * feed-window-blocks.tsx; этот файл — обвязка React: состояние, ссылки,
 * эффекты и порядок прохода. Немного больше 300 строк (I5): перенос списка в
 * рендере, проход геометрии и слежение за экраном делят одни ссылки и один
 * порядок эффектов — разносить их по хукам значило бы спрятать порядок коммита.
 *
 * Распорка высотой 0 стоит с отрицательным отступом: она не добавляет лишний
 * зазор колонки — геометрия окна и полной ленты совпадают до пикселя.
 */

/** Запас окна за краями экрана (px): больше зоны предзапроса истории
 *  (HISTORY_TRIGGER_PX = 600) — когда сентинел входит в зону, окно уже
 *  доходит до верха списка, и догруженная страница встаёт в DOM сразу. */
export const FEED_OVERSCAN_MIN_PX = 900;
/** Потолок стартового хвоста и хвоста у низа (блоков) — страховка от
 *  вырожденных блоков нулевой высоты. */
const TAIL_BLOCKS = 150;
/** Минимум блоков стартового хвоста. */
const MIN_TAIL_BLOCKS = 8;
/** Экран до первого замера вьюпорта (px) — реф вьюпорта пуст в первом рендере. */
const VIEWPORT_GUESS_PX = 900;

/** Стартовый хвост: блоков столько, чтобы по оценке высоты закрыть экран с
 *  запасом. Константный хвост в 150 блоков (~450 сообщений) держал главный
 *  поток 1,4 с на каждом переключении бесед (трасса, Chromium 156). */
function tailCountFor(estimate: number, viewportHeight: number): number {
  const count =
    Math.ceil((viewportHeight + FEED_OVERSCAN_MIN_PX) / Math.max(MIN_ESTIMATE_PX, estimate)) + 2;
  return Math.min(TAIL_BLOCKS, Math.max(MIN_TAIL_BLOCKS, count));
}

function sameKeys(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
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
  /** Зазор между блоками колонки (px) — только до первого замера живой
   *  раскладки: масштаб интерфейса меняет rem (`gap-3` — это 12…15 px),
   *  поэтому таблица меряет зазор колонки сама (`columnGap`). */
  gap?: number;
  viewportRef: RefObject<HTMLElement | null>;
}): FeedWindowView & { api: FeedWindowApi } {
  const keys = useMemo(() => blocks.map((block) => block.key), [blocks]);
  const keyIndex = useMemo(() => new Map(keys.map((key, i) => [key, i])), [keys]);
  const blockOfMessage = useMemo(() => {
    const map = new Map<string, string>();
    for (const block of blocks) for (const id of block.messageIds ?? []) map.set(id, block.key);
    return map;
  }, [blocks]);

  // Стартовая оценка высоты: по измерениям этой ленты, иначе — последней
  // меренной; от неё зависит и стартовый хвост.
  const initialEstimate = useMemo(() => averageBlockHeight(scope), [scope]);
  const estimate = useRef(initialEstimate);
  const gapRef = useRef(gap);
  /** Экран у конца списка (читатель у низа) — по последнему проходу геометрии. */
  const followTail = useRef(true);
  const latest = useRef<FeedList>({ blocks, keys, keyIndex, blockOfMessage, range: EMPTY_RANGE });
  /** Стартовый хвост на сейчас (блоков). */
  const tailCount = useCallback(
    (): number =>
      tailCountFor(
        averageBlockHeight(scope),
        viewportRef.current?.clientHeight || VIEWPORT_GUESS_PX,
      ),
    [scope, viewportRef],
  );

  /** Таблица высот по памяти измерений и оценке — для предсказания распорок
   *  (без побочных эффектов: есть и из рендера). */
  const predict = useCallback(
    (nextKeys: readonly string[]): Float64Array =>
      predictOffsets(nextKeys, peekHeightMemory(scope), estimate.current, gapRef.current),
    [scope],
  );

  // Список блоков изменился (догрузка, входящие, пересборка серий): окно
  // переносится на новый список по ключам ПРЯМО В РЕНДЕРЕ — React сразу
  // рисует нужные блоки, без промежуточного коммита с чужими. Сравнение — по
  // СОДЕРЖИМУ: блоки пересобираются с теми же ключами на любой рефеч ленты,
  // выделение, плашку непрочитанных; сверка по идентичности массива стирала
  // окно целиком (все блоки размонтировались кадром, таблица и якорь — в ноль).
  // Распорки нового диапазона — в ТОМ ЖЕ коммите (см. «Распорки меняются…»).
  const [list, setList] = useState<WindowState>(() => {
    const range = tailRange(tailCount(), keys.length);
    return {
      keys,
      range,
      spacers: spacerPair(predict(keys), range, gapRef.current),
      gap: gapRef.current,
    };
  });
  const stale = !sameKeys(list.keys, keys);
  if (stale) {
    const range = remapRange(list.range, list.keys, keys, (id) => blockOfMessage.get(id), {
      tailCount: tailCount(),
      followTail: followTail.current,
    });
    const columnGap = gapRef.current;
    setList({
      keys,
      range,
      spacers: spacerPair(predict(keys), range, columnGap),
      gap: columnGap,
    });
  }
  const range = stale ? EMPTY_RANGE : list.range;
  latest.current = { blocks, keys, keyIndex, blockOfMessage, range };

  const blockEls = useRef(new Map<string, HTMLElement>());
  const refCallbacks = useRef(new Map<string, RefCallback<HTMLDivElement>>());
  const observed = useRef(new Map<string, HTMLElement>());
  const resizeObserver = useRef<ResizeObserver | null>(null);
  const topSpacerRef = useRef<HTMLDivElement | null>(null);
  const bottomSpacerRef = useRef<HTMLDivElement | null>(null);
  /** Таблица прошлой геометрии — «до изменения»: сдвиг считается против неё. */
  const snapshot = useRef<FeedSnapshot | null>(null);
  const pendingReveal = useRef<PendingReveal | null>(null);

  /** Зазор колонки — из живой раскладки родителя блоков. Нет раскладки
   *  (стенд) — прежний замер либо проп. */
  const columnGap = useCallback((): number => {
    for (const el of blockEls.current.values()) {
      const parent = el.parentElement;
      const css = parent ? getComputedStyle(parent).rowGap : '';
      const value = css === 'normal' ? 0 : Number.parseFloat(css);
      if (Number.isFinite(value)) {
        gapRef.current = value;
        return value;
      }
      break;
    }
    return gapRef.current;
  }, []);

  const overscan = useCallback((): number => {
    const viewport = viewportRef.current;
    return Math.max(FEED_OVERSCAN_MIN_PX, (viewport?.clientHeight ?? 0) * 1.5);
  }, [viewportRef]);

  /** Якорь по живой геометрии — по списку и окну последнего рендера. */
  const capture = useCallback(
    (offsets: Float64Array, header: number): FeedAnchor | null => {
      const viewport = viewportRef.current;
      return viewport
        ? captureAnchor(viewport, latest.current, blockEls.current, gapRef.current, offsets, header)
        : null;
    },
    [viewportRef],
  );

  /** Читатель у низа (экран в половине запаса от конца списка) — так решается
   *  перенос окна на новый список: у короткой ленты окно доходит до конца
   *  всегда, и сверка по границе уводила окно от читателя у начала. */
  const trackFollow = useCallback((): void => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    followTail.current =
      viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= overscan() / 2;
  }, [overscan, viewportRef]);

  /** Переснять якорь по живой прокрутке: прыжок или прокрутка увели экран от
   *  прежнего якоря — сдвиг против него правил бы чужой район ленты. */
  const settle = useCallback((): void => {
    trackFollow();
    const current = snapshot.current;
    if (!current) return;
    snapshot.current = { ...current, anchor: capture(current.offsets, current.header) };
  }, [capture, trackFollow]);

  /** Один проход геометрии: измерить → распорки → удержать якорь → новый якорь. */
  const sync = useCallback((): void => {
    const viewport = viewportRef.current;
    const current = latest.current;
    const { blocks, range } = current;
    if (!viewport) return;
    if (blocks.length === 0 || range.start >= range.end) {
      snapshot.current = null;
      return;
    }
    const gap = columnGap();
    // 1. Таблица высот (feed-window-geometry.ts): измерить отрисованные →
    //    память; остальное — память либо оценка, живущая до измерения.
    const measured = measureBlocks(scope, current, blockEls.current, estimate.current, gap);
    estimate.current = measured.estimate;
    const offsets = measured.offsets;

    // 2. Распорки — точная высота скрытых блоков (в коммите они встали
    //    предсказанными по прошлой таблице — здесь только уточнение). ДО
    //    сдвига якоря: браузер режет scrollTop по ТЕКУЩЕЙ высоте прокрутки.
    const [top, bottom] = spacerPair(offsets, range, gap);
    applySpacer(topSpacerRef.current, top, gap);
    applySpacer(bottomSpacerRef.current, bottom, gap);

    const previous = snapshot.current;
    const header = measureHeader(
      current,
      blockEls.current,
      viewport,
      offsets,
      previous?.header ?? 0,
    );

    // 3. Удержать якорь — сдвиг против прошлой таблицы (якорь всегда несёт
    //    сообщение-ключ; его виды и правила замера — feed-window-geometry.ts).
    if (previous?.anchor) {
      const shift = anchorShift(previous.anchor, current, blockEls.current, offsets);
      if (Math.abs(shift) > SHIFT_EPSILON_PX) viewport.scrollTop += shift;
    }

    trackFollow();
    // 4. Новый якорь — по живой геометрии.
    snapshot.current = { offsets, header, anchor: capture(offsets, header) };
  }, [capture, columnGap, scope, trackFollow, viewportRef]);

  /** Окно по цели: прыжок, место чтения, дотяжка перелёта (feed-window-navigation.ts). */
  const navigation = useMemo(
    () =>
      createFeedNavigation({
        viewportRef,
        latest,
        snapshot,
        gapRef,
        blockEls,
        pendingReveal,
        predict,
        overscan,
        settle,
        setList,
      }),
    [blockEls, gapRef, latest, overscan, pendingReveal, predict, settle, snapshot, viewportRef],
  );

  /** Экран у края окна ближе половины запаса — окно пошире; null — окно держит. */
  const nextWindow = useCallback((): FeedWindowRange | null => {
    const viewport = viewportRef.current;
    const { blocks, range } = latest.current;
    const current = snapshot.current;
    if (!viewport || blocks.length === 0) return null;
    if (!current || current.offsets.length !== blocks.length + 1) return null;
    const { offsets, header } = current;
    // Верхний край экрана в координатах таблицы блоков.
    const top = viewport.scrollTop - header;
    const slack = windowSlack(
      offsets,
      range,
      visibleRange(offsets, gapRef.current, top, viewport.clientHeight),
    );
    const reserve = overscan() / 2;
    if (slack.top >= reserve && slack.bottom >= reserve) return null;
    const next = clampWindow(
      windowAround(offsets, gapRef.current, top, viewport.clientHeight, overscan()),
    );
    return sameRange(next, range) ? null : next;
  }, [overscan, viewportRef]);

  /** Экран ушёл от окна — переставить окно к экрану синхронно, до отрисовки.
   *  Распорки — тем же коммитом: высота прокрутки не проваливается. */
  const moveWindow = useCallback((): void => {
    const next = nextWindow();
    if (!next) return;
    const { commitWindow } = navigation;
    flushSync(() => commitWindow(next));
  }, [navigation, nextWindow]);

  /** Якорь — под живым краем экрана, окно — вокруг экрана (программный скролл). */
  const afterScroll = useCallback((): void => {
    settle();
    moveWindow();
  }, [moveWindow, settle]);

  const api = useMemo(() => {
    const { reveal, restore, mountAround, scrollTarget } = navigation;
    return { reveal, restore, mountAround, scrollTarget, afterScroll };
  }, [afterScroll, navigation]);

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
  // изменения», считаем сдвиг против неё. Здесь же — исполнение прыжка и
  // восстановления места: позже layout-эффектов всех детей хозяина.
  useLayoutEffect(() => {
    sync();
    const pending = pendingReveal.current;
    const viewport = viewportRef.current;
    if (!pending || !viewport) return;
    const row = rowIn(viewport, pending.messageId);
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

  return {
    range,
    spacers: list.spacers,
    gap: list.gap,
    blockRef,
    topSpacerRef,
    bottomSpacerRef,
    api,
  };
}
