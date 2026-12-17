import {
  buildOffsets,
  clampWindow,
  sameRange,
  visibleRange,
  windowAround,
  windowSlack,
  type FeedWindowRange,
} from './feed-window-core.js';
import {
  heightMemory,
  MIN_ESTIMATE_PX,
  noteAverageHeight,
  pruneHeightMemory,
  stickyHeights,
} from './feed-window-heights.js';

/**
 * Проход геометрии окна ленты — чистые шаги (хук — use-feed-window.tsx, #1134):
 * измерить отрисованные блоки → таблица высот; якорь под краем экрана; сдвиг
 * прокрутки, удерживающий якорь. Шаги не знают React: DOM и таблица приходят
 * аргументами, результат возвращается. Инвариант прохода — «компенсация сдвига
 * ровно одна» — читается здесь целиком и проверяется стендом без хука.
 */

/** Точка, которую держим на экране. */
export interface FeedAnchor {
  blockKey: string;
  /** Сообщение-ключ ряда: сам ряд либо первое сообщение блока — по нему блок
   *  находится после слияния серий (ключ блока при этом меняется). */
  messageId: string | null;
  /** true — ряд (место в блоке меряется по живой строке); false — верх блока
   *  по таблице (блок скрыт за окном, внутреннего смещения нет). */
  byRow: boolean;
  /** Верх блока от начала списка блоков по таблице высот на момент снятия (px). */
  blockOffset: number;
  /** Верх ряда внутри блока (px); у блочного якоря — 0. */
  inner: number;
}

/** Итог прохода — таблица прошлой геометрии: следующий проход считает сдвиг
 *  против неё. */
export interface FeedSnapshot {
  offsets: Float64Array;
  /** Верх списка блоков в координатах прокрутки: шапка колонки над первым
   *  блоком (отступ, сентинел, зазор). */
  header: number;
  anchor: FeedAnchor | null;
  /** Позиция прокрутки на момент снятия снимка: нужна, чтобы отличить
   *  усечение `scrollTop` браузером при сжатии контента выше якоря от
   *  несдвинутой прокрутки (иначе отрицательный `shift` вычитается дважды). */
  scrollTop: number;
}

/** Отрисованные элементы блоков — по ключам окна. */
export type BlockEls = ReadonlyMap<string, HTMLElement>;

/** Блоки списка и их окно — всё, что шагам геометрии нужно знать о ленте. */
export interface WindowBlocks {
  blocks: readonly { messageIds?: readonly string[] }[];
  keys: readonly string[];
  /** Ключ блока → индекс; сообщение → его блок (ключ блока меняется, когда
   *  серии сливаются). */
  keyIndex: ReadonlyMap<string, number>;
  blockOfMessage: ReadonlyMap<string, string>;
  range: FeedWindowRange;
}

/** Меньше — шум субпиксельного округления. */
export const SHIFT_EPSILON_PX = 0.01;

/** Строка сообщения под `root`; null — не смонтирована. */
export function rowIn(root: ParentNode, messageId: string): HTMLElement | null {
  return root.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(messageId)}"]`);
}

/** Зазор колонки — из живой раскладки родителя верхней распорки (хосты на
 *  `gap-0` отдают 0; для лент с `gap > 0` масштаб интерфейса меняет rem, и
 *  таблица меряет живой `rowGap`). Нет раскладки (стенд) — прежний замер либо проп. */
export function columnGapOf(
  topSpacer: HTMLElement | null,
  blockEls: BlockEls,
  fallback: number,
): number {
  const parent = topSpacer?.parentElement ?? blockEls.values().next().value?.parentElement ?? null;
  if (!parent) return fallback;
  const css = getComputedStyle(parent).rowGap;
  const value = css === 'normal' ? 0 : Number.parseFloat(css);
  return Number.isFinite(value) ? value : fallback;
}

/**
 * 1. Таблица высот: измерить отрисованные блоки → память измерений; остальное —
 * память либо оценка, назначенная один раз и живущая до измерения. Средняя
 * оценка — по тому, что мерилось в этом проходе. Отступы живут ВНУТРИ блока
 * (`padding-top`), отрицательных margin нет — `getBoundingClientRect().height`
 * всегда равен точной высоте блока в потоке.
 */
export function measureBlocks(
  scope: string,
  { keys, range }: Pick<WindowBlocks, 'keys' | 'range'>,
  blockEls: BlockEls,
  estimate: number,
  gap: number,
): { offsets: Float64Array; estimate: number } {
  const memory = heightMemory(scope);
  pruneHeightMemory(scope, keys);
  let measured = 0;
  let sum = 0;
  for (let i = range.start; i < range.end; i++) {
    const key = keys[i] ?? '';
    const el = blockEls.get(key);
    if (!el) continue;
    const height = el.getBoundingClientRect().height;
    memory.measured.set(key, height);
    memory.estimated.delete(key);
    measured += 1;
    sum += height;
  }
  if (measured === 0) {
    return { offsets: buildOffsets(stickyHeights(keys, memory, estimate), gap), estimate };
  }
  const next = Math.max(MIN_ESTIMATE_PX, sum / measured);
  noteAverageHeight(next);
  return { offsets: buildOffsets(stickyHeights(keys, memory, next), gap), estimate: next };
}

/**
 * Шапка колонки над первым блоком в координатах прокрутки: измеряется по
 * верхней распорке ДО записи новых высот распорок (исключает второй forced
 * layout в проходе геометрии). Верх распорки не двигается от изменения её
 * собственной высоты: при `gap = 0` или ненулевой распорке он равен шапке,
 * при нулевой распорке и `gap > 0` сдвинут вверх ровно на `gap`.
 */
export function measureHeader(
  { keys, range }: Pick<WindowBlocks, 'keys' | 'range'>,
  blockEls: BlockEls,
  topSpacer: HTMLElement | null,
  viewport: HTMLElement,
  offsets: ArrayLike<number>,
  gap: number,
  previous: number,
): number {
  const edge = viewport.getBoundingClientRect().top;
  if (topSpacer) {
    const spacerTop = topSpacer.getBoundingClientRect().top;
    const spacerHeight = Number.parseFloat(topSpacer.style.height) || 0;
    const offsetForZeroGap = spacerHeight > 0 ? 0 : gap;
    return spacerTop - edge + viewport.scrollTop + offsetForZeroGap;
  }
  for (let i = range.start; i < range.end; i++) {
    const el = blockEls.get(keys[i] ?? '');
    if (!el) continue;
    return el.getBoundingClientRect().top - edge + viewport.scrollTop - (offsets[i] ?? 0);
  }
  return previous;
}

/**
 * Якорь по живой геометрии — что держим на экране. Два случая:
 * - **Ряд** — первый видимый ряд (низ ниже верхнего края экрана); над первым
 *   рядом блока стоит его шапка (чип даты, автор), поэтому место ряда в блоке
 *   меряется живьём;
 * - **Верх блока** — строк окна на экране нет, читатель в распорке над
 *   скрытым блоком: держим верх блока у края по таблице высот.
 * Окно от начала списка (над первым блоком видна шапка колонки) — тоже ряд:
 * первый ряд первого блока, он отрисован.
 * Якорь всегда несёт сообщение-ключ: якорь «верх блока» без него терялся,
 * когда серия первого блока сливалась с догруженной (трасса открытия беседы
 * с непрочитанными, Chromium 156).
 */
export function captureAnchor(
  viewport: HTMLElement,
  list: WindowBlocks,
  blockEls: BlockEls,
  gap: number,
  offsets: Float64Array,
  header: number,
): FeedAnchor | null {
  const { blocks, keys, range } = list;
  if (range.start >= range.end) return null;
  const edge = viewport.getBoundingClientRect().top;
  for (let i = range.start; i < range.end; i++) {
    const key = keys[i] ?? '';
    const el = blockEls.get(key);
    if (!el) continue;
    const blockTop = el.getBoundingClientRect().top;
    if (blockTop > edge) break; // экран выше этого блока — якорь по таблице
    for (const row of el.querySelectorAll<HTMLElement>('[data-message-id]')) {
      if (row.getBoundingClientRect().bottom > edge) {
        return {
          blockKey: key,
          messageId: row.dataset.messageId ?? null,
          byRow: true,
          blockOffset: offsets[i] ?? 0,
          inner: row.getBoundingClientRect().top - blockTop,
        };
      }
    }
  }
  // Строк окна на экране нет: якорь — блок у края экрана по таблице.
  // Декоративные блоки без сообщений (например, отдельный блок `DayChip`)
  // пропускаем к ближайшему блоку с `messageIds`: ключ `DayChip` исчезает при
  // догрузке старых сообщений того же дня, а id первого сообщения стабилен.
  const top = viewport.scrollTop - header;
  const rawStart = visibleRange(offsets, gap, top, 1).start;
  let start = rawStart;
  while (start < blocks.length && !blocks[start]?.messageIds?.length) {
    start += 1;
  }
  if (start >= blocks.length) start = rawStart;
  const key = keys[start];
  if (key === undefined) return null;
  const messageId = blocks[start]?.messageIds?.[0] ?? null;
  const blockOffset = offsets[start] ?? 0;
  const el = blockEls.get(key);
  const first = el && messageId ? rowIn(el, messageId) : null;
  if (el && first) {
    return {
      blockKey: key,
      messageId,
      byRow: true,
      blockOffset,
      inner: first.getBoundingClientRect().top - el.getBoundingClientRect().top,
    };
  }
  return { blockKey: key, messageId, byRow: false, blockOffset, inner: 0 };
}

/**
 * Сдвиг прокрутки, удерживающий якорь: разность смещений якоря в старой и
 * новой таблице высот. Блок якоря мог пересобраться (серия слилась) — ищется
 * и по ключу, и по сообщению ряда. Ряд отрисован — его место в блоке меряется
 * заново (слияние, рост строки выше). Якорь «верх блока» при том же блоке
 * внутреннего смещения не имеет: над первым рядом стоит шапка блока, и
 * повторный замер по строке принимал её за изменение выше якоря (лишние
 * 36 px на каждом проходе, трасса открытия с непрочитанными).
 * Блока якоря в новом списке нет — 0 (сдвига не было).
 */
export function anchorShift(
  anchor: FeedAnchor,
  { keyIndex, blockOfMessage }: Pick<WindowBlocks, 'keyIndex' | 'blockOfMessage'>,
  blockEls: BlockEls,
  offsets: ArrayLike<number>,
): number {
  const sameBlock = keyIndex.has(anchor.blockKey);
  const key = sameBlock
    ? anchor.blockKey
    : (blockOfMessage.get(anchor.messageId ?? '') ?? anchor.blockKey);
  const index = keyIndex.get(key);
  if (index === undefined) return 0;
  let inner = anchor.inner;
  const el = blockEls.get(key);
  const row =
    el && anchor.messageId && (anchor.byRow || !sameBlock) ? rowIn(el, anchor.messageId) : null;
  if (el && row) inner = row.getBoundingClientRect().top - el.getBoundingClientRect().top;
  return (offsets[index] ?? 0) + inner - anchor.blockOffset - anchor.inner;
}

/** Нижний якорь полосы обсуждения поста (#1636): пока открывается/закрывается
 *  тред и меняется ширина ленты, полоса остаётся в точке клика. */
export interface StripHold {
  messageId: string;
  /** Нижняя кромка полосы от верхнего края вьюпорта на момент захвата, px. */
  bottom: number;
}

/** Полоса-тумблер треда (`[data-thread-strip]`) в строке сообщения; null —
 *  строка не смонтирована. */
export function threadStripIn(root: ParentNode, messageId: string): HTMLElement | null {
  return rowIn(root, messageId)?.querySelector<HTMLElement>('[data-thread-strip]') ?? null;
}

/** Захватить полосу для удержания: null — полосы нет в DOM или она вне
 *  вьюпорта (тред открыт/закрыт не с полосы — держать нечего, обычный якорь). */
export function captureStripHold(viewport: HTMLElement, messageId: string): StripHold | null {
  const strip = threadStripIn(viewport, messageId);
  if (!strip) return null;
  const viewportRect = viewport.getBoundingClientRect();
  const rect = strip.getBoundingClientRect();
  if (rect.bottom <= viewportRect.top || rect.top >= viewportRect.bottom) return null;
  return { messageId, bottom: rect.bottom - viewportRect.top };
}

/** Сдвиг прокрутки, удерживающий нижнюю кромку полосы на месте захвата;
 *  null — полосы больше нет в DOM (падать на обычный якорь). */
export function stripHoldShift(hold: StripHold, viewport: HTMLElement): number | null {
  const strip = threadStripIn(viewport, hold.messageId);
  if (!strip) return null;
  const bottom = strip.getBoundingClientRect().bottom - viewport.getBoundingClientRect().top;
  return bottom - hold.bottom;
}

/** Перебазировать цель на живое положение полосы (ручная прокрутка во время
 *  удержания): следующий ресайз держит её уже в новой точке. */
export function rebaseStripHold(hold: StripHold | null, viewport: HTMLElement): void {
  if (!hold) return;
  const strip = threadStripIn(viewport, hold.messageId);
  if (!strip) return;
  hold.bottom = strip.getBoundingClientRect().bottom - viewport.getBoundingClientRect().top;
}

/**
 * Проверить, подошёл ли экран к краю текущего окна ближе половины `overscan`:
 * если да — вернуть новый диапазон окна вокруг экрана, иначе `null`.
 */
export function nextWindowRange(
  viewport: HTMLElement | null,
  blockCount: number,
  range: FeedWindowRange,
  snapshot: FeedSnapshot | null,
  gap: number,
  overscanPx: number,
): FeedWindowRange | null {
  if (!viewport || blockCount === 0) return null;
  if (!snapshot || snapshot.offsets.length !== blockCount + 1) return null;
  const { offsets, header } = snapshot;
  const top = viewport.scrollTop - header;
  const slack = windowSlack(offsets, range, visibleRange(offsets, gap, top, viewport.clientHeight));
  const reserve = overscanPx / 2;
  // У краёв списка дальше монтировать нечего — отсутствие запаса за краем
  // не должно отключать гистерезис и вызывать лишний `flushSync` на каждый шаг.
  const topOk = range.start === 0 || slack.top >= reserve;
  const bottomOk = range.end >= blockCount || slack.bottom >= reserve;
  if (topOk && bottomOk) return null;
  const next = clampWindow(windowAround(offsets, gap, top, viewport.clientHeight, overscanPx));
  return sameRange(next, range) ? null : next;
}

/**
 * Применить сдвиг прокрутки в write-батче геометрии:
 * - при активном `pinBottom` и `shift <= 0` удерживает дно ленты (рост нижнего
 *   пузыря, новое сообщение, либо одновременная обрезка верха на рефече и рост
 *   низа); преппенд сверху (`shift > 0`) сюда не попадает — его держит якорь;
 * - при смещении якоря (`|shift| > SHIFT_EPSILON_PX`) компенсирует сдвиг,
 *   учитывая браузерное усечение `scrollTop`: если высота контента сжалась
 *   выше якоря (`shift < 0`), браузер уже усекает `scrollTop` до нового `max`
 *   ДО `sync()`, и базой служит `previousScrollTop`, а не усечённый `scrollTop`
 *   (иначе лента прыгает вверх вдвойне, #1181).
 */
export function applyScrollShift(
  viewport: HTMLElement,
  shift: number,
  pinBottom: boolean,
  previousScrollTop: number | null = null,
): void {
  const max = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
  if (pinBottom && shift <= SHIFT_EPSILON_PX) {
    if (max - viewport.scrollTop > 0.5) viewport.scrollTop = max;
    return;
  }
  if (Math.abs(shift) > SHIFT_EPSILON_PX) {
    // Браузер уже урезал scrollTop к новому потолку `max`: отнимать shift от
    // урезанного значения нельзя — считаем цель от прошлой позиции снимка.
    const clampedByBrowser =
      shift < 0 &&
      previousScrollTop !== null &&
      previousScrollTop > viewport.scrollTop &&
      max - viewport.scrollTop <= 1;
    const base = clampedByBrowser ? previousScrollTop : viewport.scrollTop;
    const target = Math.min(Math.max(0, base + shift), max);
    if (Math.abs(target - viewport.scrollTop) > SHIFT_EPSILON_PX) {
      viewport.scrollTop = target;
    }
  }
}
