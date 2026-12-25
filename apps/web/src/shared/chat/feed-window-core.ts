/**
 * Оконная виртуализация ленты — чистая математика окна (#1134).
 *
 * Лента — список БЛОКОВ (серия сообщений с её дата-чипом), разложенных в
 * колонке с межблочным зазором `gap`. В DOM живут только блоки окна
 * `[start, end)`; скрытые блоки заменяет распорка точной высоты. Структура
 * колонки при этом та же, что без окна:
 *
 *   [сентинел] gap [распорка сверху] gap [блок start] gap … gap [блок end-1]
 *   gap [распорка снизу] gap [метка просмотров]
 *
 * Распорка занимает место скрытых блоков ВМЕСТЕ с зазорами между ними; зазоры
 * по её краям остаются зазорами колонки. Поэтому позиции отрисованных блоков
 * равны их позициям в полной ленте — окно не меняет геометрию видимого.
 *
 * `offsets[i]` — верх блока `i` от начала списка (сумма высот и зазоров
 * предыдущих), `offsets[n]` — низ последнего блока плюс зазор. Вся механика
 * держит одно правило: СДВИГ видимого = разность смещений блока-якоря в
 * старой и новой таблице высот (см. use-feed-window.tsx).
 */

export interface FeedWindowRange {
  /** Индекс первого отрисованного блока. */
  start: number;
  /** Индекс за последним отрисованным блоком (эксклюзивно). */
  end: number;
}

export const EMPTY_RANGE: FeedWindowRange = { start: 0, end: 0 };

/** Число таблицы сумм; вне таблицы — 0 (поиски ходят только по допустимым индексам). */
function at(table: ArrayLike<number>, i: number): number {
  return table[i] ?? 0;
}

/** Суммы высот: `offsets[i]` — верх блока `i`, длина `n + 1`. */
export function buildOffsets(heights: ArrayLike<number>, gap: number): Float64Array {
  const offsets = new Float64Array(heights.length + 1);
  let sum = 0;
  for (let i = 0; i < heights.length; i++) {
    offsets[i] = sum;
    sum += Math.max(0, at(heights, i)) + gap;
  }
  offsets[heights.length] = sum;
  return offsets;
}

/** Высота блока `i` по суммам. */
export function blockHeight(offsets: ArrayLike<number>, gap: number, i: number): number {
  return at(offsets, i + 1) - at(offsets, i) - gap;
}

/** Первый индекс в `[0, n)`, у которого низ блока ниже `y` (строго); `n` — нет такого. */
function firstBottomBelow(offsets: ArrayLike<number>, gap: number, y: number): number {
  const n = offsets.length - 1;
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (at(offsets, mid + 1) - gap > y) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** Первый индекс в `[0, n]`, у которого верх блока не ниже `y`; `n` — нет такого. */
function firstTopAtLeast(offsets: ArrayLike<number>, y: number): number {
  const n = offsets.length - 1;
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (at(offsets, mid) >= y) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** Распорка СВЕРХУ: место скрытых блоков `[0, start)` с зазорами между ними. */
export function topSpacerHeight(offsets: ArrayLike<number>, start: number, gap: number): number {
  return start <= 0 ? 0 : at(offsets, start) - gap;
}

/** Распорка СНИЗУ: место скрытых блоков `[end, n)` с зазорами между ними. */
export function bottomSpacerHeight(offsets: ArrayLike<number>, end: number, gap: number): number {
  const n = offsets.length - 1;
  return end >= n ? 0 : at(offsets, n) - at(offsets, end) - gap;
}

/** Возвращает стабильный идентификатор самого нижнего сообщения ленты (для отличия
 *  роста существующего блока от прихода нового сообщения, #1844). */
export function tailMessageIdOf(
  blocks: readonly { key: string; messageIds?: readonly string[] }[],
): string | null {
  const tail = blocks[blocks.length - 1];
  if (!tail) return null;
  const ids = tail.messageIds;
  return ids && ids.length > 0 ? (ids[ids.length - 1] ?? tail.key) : tail.key;
}

/** Решает, нужно ли прижать ленту к низу и сохранять ли прижим после подавления (#1844, #1868). */
export function resolvePinBottomState(params: {
  heldShift: number | null;
  pinBottomEnabled: boolean;
  wasPinnedAtBottom: boolean;
  canAutoFollow: boolean;
  sameTailMessage: boolean;
  tailMounted: boolean;
  suppressed: boolean;
  /** Первичная посадка на первых появившихся блоках (холодный вход без якоря открытия):
   *  прижимает ленту на дно до отрисовки даже при неактивном окне (#1868). */
  isInitialMount?: boolean;
}): { pin: boolean; preservePin: boolean } {
  const allowPin =
    params.heldShift === null &&
    params.pinBottomEnabled &&
    params.wasPinnedAtBottom &&
    ((Boolean(params.isInitialMount) && params.tailMounted) ||
      params.canAutoFollow ||
      (params.sameTailMessage && params.tailMounted));
  return { pin: allowPin && !params.suppressed, preservePin: allowPin && params.suppressed };
}

/** Распорки диапазона по таблице высот: `[верхняя, нижняя]`. */
export function spacerPair(
  offsets: ArrayLike<number>,
  range: FeedWindowRange,
  gap: number,
): [number, number] {
  return [topSpacerHeight(offsets, range.start, gap), bottomSpacerHeight(offsets, range.end, gap)];
}

/**
 * Блоки, пересекающие экран `[scrollTop, scrollTop + viewportHeight)`: первый,
 * чей низ ниже верхнего края, и все до последнего, чей верх выше нижнего края.
 * Пустой список — `{ 0, 0 }`; экран за пределами списка — `{ n, n }`.
 */
export function visibleRange(
  offsets: ArrayLike<number>,
  gap: number,
  scrollTop: number,
  viewportHeight: number,
): FeedWindowRange {
  const n = offsets.length - 1;
  if (n <= 0) return EMPTY_RANGE;
  const start = firstBottomBelow(offsets, gap, scrollTop);
  if (start >= n) return { start: n, end: n };
  const end = firstTopAtLeast(offsets, scrollTop + Math.max(0, viewportHeight));
  return { start, end: Math.max(start + 1, end) };
}

/** Окно, покрывающее экран с запасом `overscan` px сверху и снизу. */
export function windowAround(
  offsets: ArrayLike<number>,
  gap: number,
  scrollTop: number,
  viewportHeight: number,
  overscan: number,
): FeedWindowRange {
  const n = offsets.length - 1;
  if (n <= 0) return EMPTY_RANGE;
  const start = firstBottomBelow(offsets, gap, scrollTop - overscan);
  const end = Math.min(
    n,
    Math.max(
      start + 1,
      firstTopAtLeast(offsets, scrollTop + Math.max(0, viewportHeight) + overscan),
    ),
  );
  return { start, end };
}

/** Окно вокруг блока `index` с запасом `overscan` px (прыжок, восстановление места). */
export function windowAroundBlock(
  offsets: ArrayLike<number>,
  gap: number,
  index: number,
  overscan: number,
): FeedWindowRange {
  const n = offsets.length - 1;
  if (n <= 0) return EMPTY_RANGE;
  const safe = Math.min(Math.max(0, index), n - 1);
  const start = firstBottomBelow(offsets, gap, at(offsets, safe) - overscan);
  const end = Math.min(
    n,
    Math.max(start + 1, firstTopAtLeast(offsets, at(offsets, safe + 1) - gap + overscan)),
  );
  return { start, end };
}

/**
 * Последние `count` блоков — стартовое окно до первых измерений (лента
 * открывается снизу).
 */
export function tailRange(count: number, total: number): FeedWindowRange {
  const n = Math.max(0, total);
  return { start: Math.max(0, n - Math.max(0, count)), end: n };
}

/** Одно и то же окно. */
export function sameRange(a: FeedWindowRange, b: FeedWindowRange): boolean {
  return a.start === b.start && a.end === b.end;
}

/** Те же ключи в том же порядке — список блоков не изменился. */
export function sameKeys(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Убрать из карты по ключам блоков записи, чьих ключей нет в живом списке:
 *  ключ блока меняется при слиянии серий и сдвиге частей догрузкой (канал-
 *  монолог, «Избранное»), и без чистки карта копила бы запись на каждый
 *  уникальный ключ за всю жизнь хоста — тот же класс, что память высот
 *  (`pruneHeightMemory`; minor валидатора 2.1). Удаление из карты не ломает
 *  уже привязанные ссылки: колбэк смонтированного блока живёт до его рефа. */
export function pruneToKeys<T>(map: Map<string, T>, live: { has(key: string): boolean }): void {
  for (const key of map.keys()) if (!live.has(key)) map.delete(key);
}

/** Потолок окна в блоках — страховка от вырожденных блоков нулевой высоты. */
export const MAX_WINDOW_BLOCKS = 400;

/** Окно не длиннее потолка (лишнее отрезается снизу). */
export function clampWindow(range: FeedWindowRange): FeedWindowRange {
  return range.end - range.start <= MAX_WINDOW_BLOCKS
    ? range
    : { start: range.start, end: range.start + MAX_WINDOW_BLOCKS };
}

/**
 * Перенести окно на новый список блоков, удерживая ТЕ ЖЕ блоки. Новые блоки
 * СВЕРХУ (догрузка истории) остаются за окном — их добавляет запас на
 * следующем проходе. Читатель у низа (`followTail`) — новые блоки хвоста
 * входят сразу: иначе входящее сообщение кадр живёт в распорке; такое окно
 * только растёт, поэтому подрезается сверху до `tailCount` блоков. У низа
 * решает ЭКРАН, а не граница окна: у короткой ленты окно всегда доходит до
 * конца списка, даже когда читатель стоит у его начала, — сверка по границе
 * переставляла окно прочь от читателя на каждой догрузке. Граница пропала в
 * новом списке (серия пересобралась и поглотила соседнюю) — её место
 * подсказывает `blockOfMessage`: блок НОВОГО списка, где теперь лежит
 * сообщение-ключ прежней границы. Пустой прежний список — хвост нового из
 * `tailCount` блоков (лента открывается снизу).
 */
export function remapRange(
  previous: FeedWindowRange,
  previousKeys: readonly string[],
  keys: readonly string[],
  blockOfMessage: (messageId: string) => string | undefined,
  options: { tailCount: number; followTail: boolean },
): FeedWindowRange {
  const { tailCount } = options;
  if (previousKeys.length === 0 || previous.end <= previous.start) {
    return tailRange(tailCount, keys.length);
  }
  const index = new Map(keys.map((key, i) => [key, i]));
  const findKey = (key: string): number | undefined =>
    index.get(key) ?? index.get(blockOfMessage(key) ?? '');
  // Сканируем от границ внутрь: если крайний блок (например, отдельный
  // DayChip при догрузке того же дня или удалённое сообщение) исчез из нового
  // списка, окно держится за ближайший выживший блок, а не сбрасывается в хвост.
  let start: number | undefined;
  for (let i = previous.start; i < previous.end; i++) {
    start = findKey(previousKeys[i] ?? '');
    if (start !== undefined) break;
  }
  let last: number | undefined;
  for (let i = previous.end - 1; i >= previous.start; i--) {
    last = findKey(previousKeys[i] ?? '');
    if (last !== undefined) break;
  }
  if (start === undefined || last === undefined || last < start) {
    return tailRange(previous.end - previous.start, keys.length);
  }
  if (options.followTail) {
    return { start: Math.max(start, keys.length - tailCount), end: keys.length };
  }
  return { start, end: last + 1 };
}

/** Строит индексные карты: серверный `messageId` → `block.key` и стабильный ключ → `block.key` (#1525). */
export function indexBlockMessages(
  blocks: readonly {
    key: string;
    messageIds?: readonly string[];
    remapKeys?: readonly string[];
  }[],
): { byMessageId: Map<string, string>; byRemapKey: Map<string, string> } {
  const byMessageId = new Map<string, string>();
  const byRemapKey = new Map<string, string>();
  for (const block of blocks) {
    for (const id of block.messageIds ?? []) byMessageId.set(id, block.key);
    for (const rk of block.remapKeys ?? []) byRemapKey.set(rk, block.key);
  }
  return { byMessageId, byRemapKey };
}

/** Запас окна за краями экрана (px) — для гистерезиса перестановки. */
export function windowSlack(
  offsets: ArrayLike<number>,
  range: FeedWindowRange,
  visible: FeedWindowRange,
): { top: number; bottom: number } {
  const n = offsets.length - 1;
  const top = at(offsets, Math.min(visible.start, n)) - at(offsets, range.start);
  const bottom = at(offsets, range.end) - at(offsets, Math.min(visible.end, n));
  return { top, bottom };
}
