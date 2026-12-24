/**
 * Чистая геометрия перестановки колонок таблицы (модель AG Grid
 * `calculateValidMoves` + `constrainDirection`, #4): адаптивный гистерезис
 * по текущей позиции соседей с мёртвой зоной, равной ширине перетаскиваемой
 * колонки. Вынесена из `data-table-header.tsx` (I5).
 */

/** Вычисляет сдвиг соседа с индексом `neighborIndex` при перетаскивании `fromIndex` в слот `landing`. */
export function columnReorderShift(
  neighborIndex: number,
  fromIndex: number,
  landing: number,
  dragWidth: number,
): number {
  const shortenedJ = neighborIndex > fromIndex ? neighborIndex - 1 : neighborIndex;
  if (shortenedJ >= landing && neighborIndex < fromIndex) return dragWidth;
  if (shortenedJ < landing && neighborIndex > fromIndex) return -dragWidth;
  return 0;
}

/** Снимок позиции заголовка колонки в единой системе координат (экранные `clientX` на старте drag). */
export interface ColumnSlotMetric {
  id: string;
  left: number;
  width: number;
}

/** Снимает геометрию заголовков колонок перед началом перетаскивания.
 *  Использует `getBoundingClientRect()` (одинаковая система координат `clientX`
 *  для закреплённых `sticky` и обычных колонок при любом `scrollLeft`), с
 *  резервным чтением `offsetLeft`/`offsetWidth` для тестовых сред без раскладки. */
export function measureColumnSlots(cells: readonly HTMLElement[]): ColumnSlotMetric[] {
  const rects = cells.map((c) => ({
    id: c.dataset.headerField ?? '',
    rect: c.getBoundingClientRect(),
    el: c,
  }));
  const hasRectLayout = rects.some((r) => r.rect.width > 0);
  return rects
    .filter((r) => r.id.length > 0)
    .map((r) => ({
      id: r.id,
      left: hasRectLayout ? r.rect.left : r.el.offsetLeft,
      width: hasRectLayout ? r.rect.width : r.el.offsetWidth,
    }));
}

/** Вычисляет целевой слот посадки перетаскиваемой колонки по координате указателя.
 *  Сравнивает только слоты своей зоны координат: реально закреплённые `sticky`
 *  среди реально закреплённых, временно не поместившиеся `pinned` среди себя,
 *  обычные среди обычных — чтобы прокрутка `scrollLeft > 0` не смешивала
 *  экранные координаты разных слоёв (#1836). */
export function computeColumnLanding({
  pointerX,
  activeFieldId,
  fromIndex,
  prevLanding,
  dragWidth,
  fields,
  slots,
  stickyIds,
}: {
  pointerX: number;
  activeFieldId: string;
  fromIndex: number;
  prevLanding: number;
  dragWidth: number;
  fields: readonly { id: string; pinned?: boolean }[];
  slots: readonly ColumnSlotMetric[];
  /** Карта реально закреплённых `position: sticky` колонок (из `stickyLayout.leftById`). */
  stickyIds?: Readonly<Record<string, number>>;
}): number {
  const hasStickyMap = stickyIds !== undefined && Object.keys(stickyIds).length > 0;
  const zoneOf = (f: { id: string; pinned?: boolean } | undefined): number => {
    if (!f?.pinned) return 2;
    if (!hasStickyMap) return 0;
    return stickyIds[f.id] !== undefined ? 0 : 1;
  };
  const activeZone = zoneOf(fields[fromIndex]);
  let landing = fields.reduce((acc, f) => acc + (zoneOf(f) < activeZone ? 1 : 0), 0);
  for (const slot of slots) {
    if (slot.id === activeFieldId) continue;
    const j = fields.findIndex((f) => f.id === slot.id);
    if (j < 0 || zoneOf(fields[j]) !== activeZone) continue;
    const shift = columnReorderShift(j, fromIndex, prevLanding, dragWidth);
    if (slot.left + shift + slot.width / 2 < pointerX) landing += 1;
  }
  return landing;
}

/** Находит заголовок и все ячейки колонки `fieldId` внутри общего контейнера таблицы. */
export function queryColumnElements(scope: HTMLElement | null, fieldId: string): HTMLElement[] {
  if (!scope) return [];
  const escaped =
    typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? CSS.escape(fieldId)
      : fieldId.replace(/["\\]/g, '\\$&');
  return [
    ...scope.querySelectorAll<HTMLElement>(
      `[data-header-field="${escaped}"], [data-cell-field="${escaped}"]`,
    ),
  ];
}
