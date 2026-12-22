/**
 * Раскладка ширин видимых колонок журнала (#937). Колонка, ширину которой
 * человек не задавал, подбирается под содержимое (в пределах
 * `minWidth..maxWidth` реестра поля), а свободная ширина рабочей зоны
 * распределяется между такими колонками — пустой полосы справа и лишнего
 * горизонтального скролла нет. Колонка, которой ширину задали ручкой или
 * двойным кликом (в пресете вида есть `width`), остаётся ровно такой.
 *
 * Гибкая колонка (`flex`, колонка названия) — единственная, которая забирает
 * свободную ширину и сжимается при переполнении (текст обрезается, полный —
 * в подсказке). Так рядом с ней фиксированная числовая колонка не меняет
 * ширину при ресайзе, а таблица не уезжает в горизонтальный скролл. Для
 * таблиц без `flex` действует прежнее правило: переполнение уходит в скролл.
 *
 * Треки остаются px-ми (fr по-прежнему запрещён: резиновый трек
 * компенсирует дельту ресайза — ручка отрывается от курсора, gotchas);
 * разницу с шириной зоны считаем здесь, в JS, и раскладываем в те же px.
 */

export interface FitColumn {
  id: string;
  /** Ширину задал человек (пресет вида хранит width): раскладка не меняет. */
  locked: boolean;
  /** Гибкая колонка: забирает свободную ширину и сжимается при переполнении. */
  flex?: boolean;
  /** Базовая ширина — дефолт реестра или сохранённая человеком, px. */
  base: number;
  /** Измеренная ширина содержимого ячеек, px (воздух добавляет раскладка). */
  content: number;
  min: number;
  /** Максимум для авто-раскладки (не даёт одной колонке съесть всю таблицу при открытии). */
  max: number;
  /** Верхний предел ручной ширины (drag / двойной клик); по умолчанию равен `max`. */
  manualMax?: number;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

const sum = (values: Iterable<number>): number => {
  let total = 0;
  for (const value of values) total += value;
  return total;
};

/**
 * Ширины колонок по id, целые px. `available` — ширина рабочей зоны под сами
 * колонки (служебные треки и зазоры вызывающий вычитает сам); `breathing` —
 * воздух сверх содержимого (COLUMN_BREATHING).
 */
export function fitColumnWidths(
  columns: readonly FitColumn[],
  available: number,
  breathing: number,
): Record<string, number> {
  const widths = new Map<string, number>();
  for (const column of columns) {
    const target = column.locked ? column.base : column.content + breathing;
    const upper = column.locked ? (column.manualMax ?? column.max) : column.max;
    widths.set(column.id, Math.round(clamp(target, column.min, upper)));
  }

  // Неизмеренная зона (первый кадр, jsdom) — дефолтные ширины, не сжимаем.
  if (!Number.isFinite(available) || available <= 0) return Object.fromEntries(widths);

  const hasFlex = columns.some((column) => column.flex);
  const free = Math.floor(available) - sum(widths.values());
  if (free > 0) {
    if (hasFlex) {
      // Свободное место сначала получают гибкие колонки без ручной ширины;
      // если все гибкие залочены меньше рабочей зоны — дотягиваем их до края,
      // чтобы при возврате границы после ресайза справа не оставалось пустой
      // полосы (#1151).
      const rest = grow(
        columns.filter((c) => c.flex && !c.locked && (widths.get(c.id) ?? 0) < c.max),
        widths,
        free,
      );
      if (rest > 0) {
        grow(
          columns.filter((c) => c.flex && c.locked && (widths.get(c.id) ?? 0) < c.max),
          widths,
          rest,
        );
      }
    } else {
      // В таблицах без flex — прежнее правило (все без ручной ширины),
      // чтобы не менять раскладку журналов.
      grow(
        columns.filter((c) => !c.locked && (widths.get(c.id) ?? 0) < c.max),
        widths,
        free,
      );
    }
    return Object.fromEntries(widths);
  }
  if (free < 0 && hasFlex) {
    // Переполнение отдаём гибкой колонке: она сжимается до min, заголовки и
    // числовые колонки остаются целыми. Если гибкая упёрлась в min — скролл.
    shrink(
      columns.filter((c) => c.flex && !c.locked && (widths.get(c.id) ?? 0) > c.min),
      widths,
      -free,
    );
  }
  return Object.fromEntries(widths);
}

/**
 * Раздаёт свободное место пропорционально запасу до `maxWidth` (широкая тема
 * письма забирает больше узкого номера) и возвращает остаток, который
 * раздать некуда: все кандидаты упёрлись в предел.
 */
function grow(columns: readonly FitColumn[], widths: Map<string, number>, free: number): number {
  let left = free;
  while (left > 0) {
    const candidates = columns.filter((c) => (widths.get(c.id) ?? 0) < c.max);
    if (candidates.length === 0) return left;
    const heads = candidates.map((c) => c.max - (widths.get(c.id) ?? 0));
    const headroom = heads.reduce((total, head) => total + head, 0);
    const share = Math.min(left, headroom);
    let given = 0;
    candidates.forEach((column, index) => {
      // floor: доли копятся в остатке и раздаются по одному px ниже.
      const growBy = Math.floor((share * heads[index]!) / headroom);
      if (growBy === 0) return;
      widths.set(column.id, (widths.get(column.id) ?? 0) + growBy);
      given += growBy;
    });
    let remainder = share - given;
    for (const column of candidates) {
      if (remainder <= 0) break;
      const width = widths.get(column.id) ?? 0;
      if (width >= column.max) continue;
      widths.set(column.id, width + 1);
      remainder -= 1;
    }
    const moved = share - remainder;
    if (moved === 0) return left;
    left -= moved;
  }
  return left;
}

/**
 * Сжимает гибкие колонки при переполнении пропорционально запасу до `minWidth`
 * (широкое название отдаёт больше узкого), не опуская их ниже минимума.
 * Возвращает остаток, который сжать некуда: таблица уйдёт в горизонтальный
 * скролл.
 */
function shrink(
  columns: readonly FitColumn[],
  widths: Map<string, number>,
  deficit: number,
): number {
  let left = deficit;
  while (left > 0) {
    const candidates = columns.filter((c) => (widths.get(c.id) ?? 0) > c.min);
    if (candidates.length === 0) return left;
    const heads = candidates.map((c) => (widths.get(c.id) ?? 0) - c.min);
    const headroom = heads.reduce((total, head) => total + head, 0);
    const share = Math.min(left, headroom);
    let taken = 0;
    candidates.forEach((column, index) => {
      const shrinkBy = Math.floor((share * heads[index]!) / headroom);
      if (shrinkBy === 0) return;
      widths.set(column.id, (widths.get(column.id) ?? 0) - shrinkBy);
      taken += shrinkBy;
    });
    let remainder = share - taken;
    for (const column of candidates) {
      if (remainder <= 0) break;
      const width = widths.get(column.id) ?? 0;
      if (width <= column.min) continue;
      widths.set(column.id, width - 1);
      remainder -= 1;
    }
    const moved = share - remainder;
    if (moved === 0) return left;
    left -= moved;
  }
  return left;
}
