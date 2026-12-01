import { buildOffsets } from './feed-window-core.js';

/**
 * Память высот блоков ленты (окно ленты, #1134): скрытые блоки заменяются
 * распорками — их высота берётся из измерений, переживает размонтирование
 * блока и всей ленты (переключение бесед). Оценкой живёт только то, что ни
 * разу не мерилось; оценку блок получает один раз и держит до измерения —
 * средняя высота не дёргает ещё не измеренные блоки.
 */

/** Оценка высоты блока до первых измерений (px). */
export const INITIAL_ESTIMATE_PX = 64;
/** Нижняя граница оценки высоты блока (px). */
export const MIN_ESTIMATE_PX = 24;
/** Память высот: столько лент переживают размонтирование с измерениями. */
const HEIGHT_MEMORY_SCOPES = 32;

/** Память высот одной ленты: измеренные и назначенные оценки — по ключу блока. */
export interface HeightMemory {
  measured: Map<string, number>;
  estimated: Map<string, number>;
}

const memories = new Map<string, HeightMemory>();

/** Средняя высота блока последней меренной ленты — стартовая оценка для новой. */
let averageHeight = INITIAL_ESTIMATE_PX;

/** Память ленты; обращение обновляет давность — свежая переживёт чистку. */
export function heightMemory(scope: string): HeightMemory {
  let memory = memories.get(scope);
  if (memory) memories.delete(scope);
  memory ??= { measured: new Map(), estimated: new Map() };
  memories.set(scope, memory);
  while (memories.size > HEIGHT_MEMORY_SCOPES) {
    const oldest = memories.keys().next().value;
    if (oldest === undefined) break;
    memories.delete(oldest);
  }
  return memory;
}

/** Память ленты без изменения давности — из рендера (предсказание распорок). */
export function peekHeightMemory(scope: string): HeightMemory | undefined {
  return memories.get(scope);
}

/**
 * Оценка средней высоты блока ленты: по измерениям ЭТОЙ ленты, иначе — по
 * последней меренной. Стартовый хвост окна закрывает «экран + запас» ровно
 * таким числом блоков: константный хвост в 150 блоков (~450 сообщений)
 * держал главный поток 1,4 с на каждом переключении (трасса, Chromium 156).
 */
export function averageBlockHeight(scope: string): number {
  const measured = peekHeightMemory(scope)?.measured;
  if (measured && measured.size > 0) {
    let sum = 0;
    for (const height of measured.values()) sum += height;
    return Math.max(MIN_ESTIMATE_PX, sum / measured.size);
  }
  return averageHeight;
}

/** Лента измерена — её средняя становится стартовой оценкой для следующих. */
export function noteAverageHeight(height: number): void {
  averageHeight = height;
}

/** Сброс памяти высот (стенд: тесты не зависят от порядка). */
export function resetHeightMemory(): void {
  memories.clear();
  averageHeight = INITIAL_ESTIMATE_PX;
}

/**
 * Таблица высот для предсказания распорок: измеренное → оценка → средняя.
 * Без побочных эффектов — можно звать из рендера.
 */
export function predictOffsets(
  keys: readonly string[],
  memory: HeightMemory | undefined,
  estimate: number,
  gap: number,
): Float64Array {
  const heights = new Float64Array(keys.length);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i] ?? '';
    heights[i] = memory?.measured.get(key) ?? memory?.estimated.get(key) ?? estimate;
  }
  return buildOffsets(heights, gap);
}

/**
 * Таблица высот прохода геометрии: измеренное и назначенное — как есть;
 * блок без того и другого получает оценку и запоминает её до измерения.
 */
export function stickyHeights(
  keys: readonly string[],
  memory: HeightMemory,
  estimate: number,
): Float64Array {
  const heights = new Float64Array(keys.length);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i] ?? '';
    let height = memory.measured.get(key) ?? memory.estimated.get(key);
    if (height === undefined) {
      height = estimate;
      memory.estimated.set(key, estimate);
    }
    heights[i] = height;
  }
  return heights;
}
