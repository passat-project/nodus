import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';

import { flushSync } from 'react-dom';

import { useCanAutoFollowRef } from './use-incoming-follow.js';
import { applySpacer, type FeedWindowView, type WindowState } from './feed-window-blocks.js';
import {
  EMPTY_RANGE,
  type FeedWindowRange,
  indexBlockMessages,
  remapRange,
  resolvePinBottomState,
  sameKeys,
  sameRange,
  spacerPair,
  tailMessageIdOf,
  tailRange,
} from './feed-window-core.js';
import {
  anchorShift,
  applyScrollShift,
  captureAnchor,
  columnGapOf,
  measureBlocks,
  measureHeader,
  nextWindowRange,
  rowIn,
  type FeedAnchor,
  type FeedSnapshot,
} from './feed-window-geometry.js';
import { resolveStripHoldShift, useFeedStripHold } from './use-feed-strip-hold.js';
import {
  averageBlockHeight,
  FEED_OVERSCAN_MIN_PX,
  peekHeightMemory,
  predictOffsets,
  tailCountFor,
} from './feed-window-heights.js';
import { createFeedNavigation, type PendingReveal } from './feed-window-navigation.js';
import { isFeedPinSuppressed, isScrollAnimating } from './scroll-owner.js';
import {
  useFeedAppendEndObserver,
  useFeedBlockRefs,
  useFeedResizeObserver,
  useFeedScrollObserver,
} from './use-feed-window-observer.js';
import type { FeedBlock, FeedList, FeedWindowApi } from './feed-window-types.js';

export type { FeedBlock, FeedSeriesMeta, FeedWindowApi } from './feed-window-types.js';

/** Порог «прижат к самому низу» для удержания низа при росте нижних пузырей
 *  (реакции, правка) — согласован с `NEAR_BOTTOM_PX` (32 px, #1844). */
const PIN_BOTTOM_EPSILON_PX = 32;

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
 * - **Прыжок к цели вне окна** (`reveal` / `revealTail`): окно один раз без
 *   `flushSync` монтируется вокруг цели (или хвоста) с запасом на всю трассу
 *   подлёта, в `useLayoutEffect` хозяина до отрисовки ставится пред-прыжок на
 *   `maxDistance`, и одним непрерывным 60-fps движением лента доезжает до
 *   живой строки (`afterScroll()` вызывается один раз по завершении).
 *
 * Строение: чистая математика — feed-window-core.ts, память высот и размеры
 * окна — feed-window-heights.ts, шаги прохода геометрии —
 * feed-window-geometry.ts, окно по цели — feed-window-navigation.ts,
 * отрисовка распорок — feed-window-blocks.tsx, наблюдение роста строк —
 * use-feed-window-observer.ts; этот файл — обвязка React: состояние, ссылки,
 * эффекты и порядок прохода.
 *
 * В хостах на `gap-0` межблочные отступы живут внутри `padding-top` блоков,
 * поэтому распорки не используют отрицательные маржины; у стендов с `gap > 0`
 * нулевая распорка гасит зазор колонки отрицательным `margin-top`.
 */

export function useFeedWindow({
  scope,
  blocks,
  gap = 0,
  viewportRef,
  pinBottom = false,
  holdStrip = null,
}: {
  /** Ключ памяти высот (беседа/тред) — измерения переживают переключение. */
  scope: string;
  blocks: readonly FeedBlock[];
  /** Зазор между блоками колонки (px): у хостов с внутренним `padding-top`
   *  блоков равен 0 (без отрицательных margin на распорках); у стендов с
   *  `row-gap` — стартовое значение до первого замера `columnGapOf`. */
  gap?: number;
  viewportRef: RefObject<HTMLElement | null>;
  /** Удерживать низ ленты при росте последнего пузыря (реакции/правка),
   *  пока читатель прижат к низу и вкладка активна. Включать после якорной
   *  фазы: заменяет отдельный компенсатор `useIncomingFollow`, исключая
   *  двойной сдвиг при догрузке истории сверху. */
  pinBottom?: boolean;
  /** Запрос удержания полосы поста (#1636): открытие/закрытие треда меняет
   *  высоту длинного поста на время анимации ширины ленты. */
  holdStrip?: { messageId: string; epoch: number } | null;
}): FeedWindowView & { api: FeedWindowApi } {
  const keys = useMemo(() => blocks.map((block) => block.key), [blocks]);
  const keyIndex = useMemo(() => new Map(keys.map((key, i) => [key, i])), [keys]);
  const { byMessageId: blockOfMessage, byRemapKey: blockOfRemapKey } = useMemo(
    () => indexBlockMessages(blocks),
    [blocks],
  );

  // Стартовая оценка высоты: по измерениям этой ленты, иначе — последней
  // меренной; от неё зависит и стартовый хвост.
  const initialEstimate = useMemo(() => averageBlockHeight(scope), [scope]);
  const estimate = useRef(initialEstimate);
  const gapRef = useRef(gap);
  /** Экран у конца списка (читатель у низа) — для переноса окна на новый список. */
  const followTail = useRef(true);
  /** Читатель прижат к самому низу (≤ 8 px) — для удержания низа при росте пузырей. */
  const pinnedAtBottom = useRef(true);
  const pinBottomRef = useRef(pinBottom);
  pinBottomRef.current = pinBottom;
  const canAutoFollow = useCanAutoFollowRef();
  const latest = useRef<FeedList>({ blocks, keys, keyIndex, blockOfMessage, range: EMPTY_RANGE });
  /** Стартовый хвост на сейчас (блоков). */
  const tailCount = useCallback(
    (): number => tailCountFor(scope, viewportRef.current?.clientHeight),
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
    const initRange = tailRange(tailCount(), keys.length);
    const gap0 = gapRef.current;
    return {
      keys,
      range: initRange,
      spacers: spacerPair(predict(keys), initRange, gap0),
      gap: gap0,
    };
  });
  const stale = !sameKeys(list.keys, keys);
  if (stale) {
    const lookup = (id: string) => blockOfRemapKey.get(id) ?? blockOfMessage.get(id);
    const nextRange = remapRange(list.range, list.keys, keys, lookup, {
      tailCount: tailCount(),
      followTail: followTail.current,
    });
    const gap0 = gapRef.current;
    setList({
      keys,
      range: nextRange,
      spacers: spacerPair(predict(keys), nextRange, gap0),
      gap: gap0,
    });
  }
  const range = stale ? EMPTY_RANGE : list.range;
  // Обновляем снимок только на актуальном проходе (не на отбрасываемом stale),
  // чтобы layout-эффекты детей (`FeedPositionAnchor`) видели свежие блоки/окно.
  if (!stale) latest.current = { blocks, keys, keyIndex, blockOfMessage, range };

  const blockEls = useRef(new Map<string, HTMLElement>());
  const topSpacerRef = useRef<HTMLDivElement | null>(null);
  const bottomSpacerRef = useRef<HTMLDivElement | null>(null);
  /** Таблица прошлой геометрии — «до изменения»: сдвиг считается против неё. */
  const snapshot = useRef<FeedSnapshot | null>(null);
  const pendingReveal = useRef<PendingReveal | null>(null);
  /** Последний коммит, прошедший `sync()`: пропускаем холостые ререндеры. */
  const syncedRef = useRef<{ blocks: readonly FeedBlock[]; range: FeedWindowRange } | null>(null);
  /** Последний ключ хвостового блока: рост высоты того же блока (реакции/правка)
   *  подталкивает ленту к низу даже в неактивном режиме (#1844). */
  const lastTailMessageIdRef = useRef<string | null>(null);
  /** Выполнена ли первичная посадка на первых непустых блоках (#1868): на холодном
   *  входе без якоря открытия `useFeedWindow` прижимает ленту на дно до отрисовки
   *  вместо отложенного `MutationObserver` примитива `MessageScroller`. */
  const initialBottomAppliedRef = useRef(false);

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

  /** Нижний якорь полосы поста (#1636): держит `[data-thread-strip]` в точке
   *  клика, пока анимируется ширина окна треда; пусто — обычный якорь. */
  const stripHold = useFeedStripHold(viewportRef, holdStrip);

  /** Читатель у низа (экран в половине запаса от конца списка — для переноса
   *  окна; в пределах 32 px от дна — для удержания низа при росте пузырей). */
  const trackFollow = useCallback((): void => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const distanceToBottom = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
    followTail.current = distanceToBottom <= overscan() / 2;
    pinnedAtBottom.current = distanceToBottom <= PIN_BOTTOM_EPSILON_PX;
  }, [overscan, viewportRef]);

  /** Переснять якорь по живой прокрутке: прыжок или прокрутка увели экран от
   *  прежнего якоря — сдвиг против него правил бы чужой район ленты. */
  const settle = useCallback((): void => {
    trackFollow();
    const current = snapshot.current;
    const viewport = viewportRef.current;
    if (!current || !viewport) return;
    const anchor = capture(current.offsets, current.header);
    snapshot.current = { ...current, anchor, scrollTop: viewport.scrollTop };
  }, [capture, trackFollow, viewportRef]);

  /** Один проход геометрии (один read-батч → один write-батч, без двойного
   *  forced layout): измерить блоки, шапку и сдвиг якоря → обновить распорки →
   *  удержать якорь (либо низ при росте последнего пузыря) → переснять якорь.
   *  `skipShift` — когда сразу после прохода сработает `pendingReveal`: старый
   *  якорь уже неактуален, лишнюю запись в `scrollTop` не делаем. */
  const sync = useCallback(
    (skipShift = false): void => {
      const viewport = viewportRef.current;
      const current = latest.current;
      const { blocks: curBlocks, range: curRange } = current;
      if (!viewport) return;
      if (curBlocks.length === 0 || curRange.start >= curRange.end) {
        snapshot.current = null;
        return;
      }
      const isInitialMount = !initialBottomAppliedRef.current;
      initialBottomAppliedRef.current = true;
      const wasPinnedAtBottom = pinnedAtBottom.current;
      // === READ-БАТЧ (до любых мутаций DOM) ===
      const gap = columnGapOf(topSpacerRef.current, blockEls.current, gapRef.current);
      gapRef.current = gap;
      const measured = measureBlocks(scope, current, blockEls.current, estimate.current, gap);
      estimate.current = measured.estimate;
      const offsets = measured.offsets;

      const previous = snapshot.current;
      const header = measureHeader(
        current,
        blockEls.current,
        topSpacerRef.current,
        viewport,
        offsets,
        gap,
        previous?.header ?? 0,
      );
      const heldShift = skipShift ? null : resolveStripHoldShift(stripHold, viewport);
      const shift =
        heldShift !== null
          ? heldShift
          : !skipShift && previous?.anchor
            ? anchorShift(previous.anchor, current, blockEls.current, offsets)
            : 0;
      const [top, bottom] = spacerPair(offsets, curRange, gap);

      // === WRITE-БАТЧ ===
      // Распорки — ДО сдвига якоря: браузер режет scrollTop по текущей высоте.
      applySpacer(topSpacerRef.current, top, gap);
      applySpacer(bottomSpacerRef.current, bottom, gap);

      const tailMessageId = tailMessageIdOf(curBlocks);
      const sameTailMessage =
        lastTailMessageIdRef.current !== null && lastTailMessageIdRef.current === tailMessageId;
      lastTailMessageIdRef.current = tailMessageId;

      let preservePin = false;
      if (!skipShift) {
        const state = resolvePinBottomState({
          heldShift,
          pinBottomEnabled: pinBottomRef.current,
          wasPinnedAtBottom,
          canAutoFollow: canAutoFollow.current(),
          sameTailMessage,
          tailMounted: curRange.end === curBlocks.length,
          suppressed: isFeedPinSuppressed(viewport) || isScrollAnimating(viewport),
          isInitialMount,
        });
        preservePin = state.preservePin;
        const previousScrollTop = heldShift !== null ? null : (previous?.scrollTop ?? null);
        applyScrollShift(viewport, shift, state.pin, previousScrollTop);
      } else if (wasPinnedAtBottom && pinBottomRef.current && isFeedPinSuppressed(viewport)) {
        // ResizeObserver во время 320 мс анимации подъёма вызывает sync(true):
        // сохраняем pinnedAtBottom, чтобы по окончании анимации сработал дожим (#1844).
        preservePin = true;
      }

      trackFollow();
      if (preservePin) pinnedAtBottom.current = true;
      const anchor = capture(offsets, header);
      snapshot.current = { offsets, header, anchor, scrollTop: viewport.scrollTop };
    },
    [canAutoFollow, capture, scope, stripHold, trackFollow, viewportRef],
  );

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

  /** Экран ушёл от окна — переставить окно к экрану синхронно, до отрисовки.
   *  Распорки — тем же коммитом: высота прокрутки не проваливается. */
  const moveWindow = useCallback((): void => {
    const { blocks: curBlocks, range: curRange } = latest.current;
    const next = nextWindowRange(
      viewportRef.current,
      curBlocks.length,
      curRange,
      snapshot.current,
      gapRef.current,
      overscan(),
    );
    if (!next) return;
    flushSync(() => navigation.commitWindow(next));
  }, [navigation, overscan, viewportRef]);

  /** Якорь — под живым краем экрана, окно — вокруг экрана (программный скролл). */
  const afterScroll = useCallback((): void => {
    settle();
    moveWindow();
  }, [moveWindow, settle]);

  const api = useMemo(() => {
    const { reveal, revealTail, restore, mountAround, isTailMounted, scrollTarget } = navigation;
    return { reveal, revealTail, restore, mountAround, isTailMounted, scrollTarget, afterScroll };
  }, [afterScroll, navigation]);

  const blockRef = useFeedBlockRefs(blockEls, keyIndex);

  // После коммита, до отрисовки: считаем геометрию только если изменились
  // блоки, окно или ждёт отложенное восстановление/показ (`pendingReveal`) —
  // холостые ререндеры хоста (ховер, печать, счётчики соседних бесед) не
  // дёргают forced layout. Рост строк внутри блока ловит ResizeObserver ниже.
  useLayoutEffect(() => {
    const prev = syncedRef.current;
    const unchanged = prev !== null && prev.blocks === blocks && sameRange(prev.range, range);
    if (unchanged && !pendingReveal.current) return;
    syncedRef.current = { blocks, range };
    const pending = pendingReveal.current;
    const viewport = viewportRef.current;
    const row =
      pending && viewport && pending.messageId !== null ? rowIn(viewport, pending.messageId) : null;
    const ready =
      pending !== null && viewport !== null && (pending.messageId === null || row !== null);
    sync(ready);
    if (ready) {
      pendingReveal.current = null;
      pending.onReady(row);
      settle();
    }
  });

  // Рост строк (картинки, превью, шрифт, ширина колонки) — после раскладки, до
  // отрисовки кадра: полный проход геометрии, окно при необходимости
  // переставляется в том же кадре. Во время активной анимации перелёта
  // (`isScrollAnimating`) только обновляем таблицу высот и распорки без сдвига
  // `scrollTop` и без пересборки окна — анимация сама ведёт прокрутку.
  const onResize = useCallback((): void => {
    const viewport = viewportRef.current;
    const owned = Boolean(viewport && isScrollAnimating(viewport));
    sync(owned);
    if (!owned) moveWindow();
  }, [moveWindow, sync, viewportRef]);
  useFeedResizeObserver({ keys, range, blockEls, onResize });
  useFeedAppendEndObserver(viewportRef, (completed) => {
    if (completed) {
      if (pinnedAtBottom.current && pinBottomRef.current) sync(false);
    } else {
      // Прерывание жестом читателя (wheel/pointerdown/клавиша/прыжок): переснимаем позицию
      // без телепорта в дно (контракт scroll-owner.ts, #1844).
      settle();
    }
  });

  // Прокрутка: якорь — под живым краем экрана; окно переставляется раз в кадр
  // (вне плавных перелётов `isScrollAnimating`).
  useFeedScrollObserver({ viewportRef, settle, afterScroll });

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
