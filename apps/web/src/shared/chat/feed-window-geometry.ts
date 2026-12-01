import { buildOffsets, visibleRange, type FeedWindowRange } from './feed-window-core.js';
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

/** Зазор колонки — из живой раскладки родителя первого отрисованного блока
 *  (масштаб интерфейса меняет rem: число из пропов промахивалось на 3 px с
 *  блока). Нет раскладки (стенд) — прежний замер либо проп. */
export function columnGapOf(blockEls: BlockEls, fallback: number): number {
  for (const el of blockEls.values()) {
    const parent = el.parentElement;
    const css = parent ? getComputedStyle(parent).rowGap : '';
    const value = css === 'normal' ? 0 : Number.parseFloat(css);
    if (Number.isFinite(value)) return value;
    break;
  }
  return fallback;
}

/**
 * 1. Таблица высот: измерить отрисованные блоки → память измерений; остальное —
 * память либо оценка, назначенная один раз и живущая до измерения. Средняя
 * оценка — по тому, что мерилось в этом проходе.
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
    // Высота блока в таблице окна — его ВНЕШНЯЯ высота в потоке. У части
    // разрезанной серии отрицательный margin-top сжимает межблочный зазор до
    // ритма строк; если считать только border-box, таблица завысит блок на
    // величину компенсации, и лента «поплывёт» при входе части в окно.
    const marginTop = Number.parseFloat(getComputedStyle(el).marginTop) || 0;
    const height = el.getBoundingClientRect().height + marginTop;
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
 * Шапка колонки над первым блоком — по живой геометрии (распорки на месте):
 * верх списка блоков в координатах прокрутки. Rect — в координатах СТРАНИЦЫ:
 * вычитаем верх самого вьюпорта (в приложении над лентой шапка; без вычета
 * шапка колонки вырастала на неё, и окно с целями перелётов уезжали вверх на
 * эту высоту). Отрисованных блоков нет — прежнее значение.
 */
export function measureHeader(
  { keys, range }: Pick<WindowBlocks, 'keys' | 'range'>,
  blockEls: BlockEls,
  viewport: HTMLElement,
  offsets: ArrayLike<number>,
  previous: number,
): number {
  const edge = viewport.getBoundingClientRect().top;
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
  // Строк окна на экране нет: якорь — блок у края экрана по таблице. Первый
  // ряд этого блока отрисован (шапка колонки над ним) — якорь-ряд.
  const top = viewport.scrollTop - header;
  const start = visibleRange(offsets, gap, top, 1).start;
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
