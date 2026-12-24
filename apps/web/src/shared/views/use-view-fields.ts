import { useCallback, useMemo } from 'react';
import type { CustomFieldDefinition, ViewSort } from '@nodus/contracts';

import { useViewStore } from './view-store.js';
import { uiPx } from '../ui/ui-scale.js';

/** Группа поля в шестерёнке вида: системные поля модуля и атрибуты (#632). */
export type FieldGroup = 'system' | 'attributes';

/** Поле представления из реестра модуля: новое поле = +1 строка реестра. */
export interface FieldDef {
  id: string;
  /** Лейбл из contracts i18n (уже разрешённая строка). */
  label: string;
  defaultVisible: boolean;
  /** Ширина колонки таблицы по умолчанию, px. */
  defaultWidth?: number;
  /** Минимум при ресайзе — подбирается под осмысленный контент поля. */
  minWidth?: number;
  /** Максимум при авто-раскладке (не ограничивает ручной ресайз и двойной клик — до `VIEW_FIELD_MAX_WIDTH`). */
  maxWidth?: number;
  /** Растягивается, заполняя свободное место (колонка названия). */
  flex?: boolean;
  /** Выравнивание ячеек и заголовка по горизонтали; по умолчанию слева. */
  align?: 'start' | 'center' | 'end';
  /** Нельзя скрыть (название сущности). */
  locked?: boolean;
  /** Группа в шестерёнке вида: системные поля модуля или «Атрибуты» (#632).
   *  Не задана — системное поле (реестры без атрибутных колонок). */
  group?: FieldGroup;
  /** Определение атрибута, из которого построено поле (#632): по нему
   *  рендерится значение (грамматика типа) и подпись в шестерёнке. Есть
   *  только у полей группы «Атрибуты» — id таких полей `cf.<fieldId>`. */
  attribute?: CustomFieldDefinition;
}

export type ViewField<T extends FieldDef = FieldDef> = T & {
  visible: boolean;
  width?: number;
  /** Колонка закреплена пользователем слева при горизонтальной прокрутке (#1836). */
  pinned?: boolean;
};

/**
 * Настройки вида: реестр модуля ⊕ сохранённое (неизвестные id отбрасываются,
 * новые поля модуля подхватываются дефолтами реестра — так система
 * масштабируется без миграций пресетов). ПОРЯДОК (концепт #4): поля с
 * сохранённым order — первыми по возрастанию order, поля без order (новые
 * в реестре или ни разу не упорядоченные) — следом в порядке реестра.
 * Дженерик сохраняет поля реестра (render и т.п.) в возвращаемом типе.
 */
export function useViewFields<T extends FieldDef>(viewKey: string, defs: T[]) {
  const stored = useViewStore((s) => s.views[viewKey]);
  const sort = useViewStore((s) => s.sorts[viewKey]);
  const rawTablePrefs = useViewStore((s) => s.tablePrefs[viewKey]);
  const setFieldVisible = useViewStore((s) => s.setFieldVisible);
  const setFieldWidth = useViewStore((s) => s.setFieldWidth);
  const setFieldWidths = useViewStore((s) => s.setFieldWidths);
  const setFieldPinned = useViewStore((s) => s.setFieldPinned);
  const unpinAllFields = useViewStore((s) => s.unpinAllFields);
  const resetFieldWidths = useViewStore((s) => s.resetFieldWidths);
  const setTablePref = useViewStore((s) => s.setTablePref);
  const applyOrder = useViewStore((s) => s.applyOrder);
  const setSort = useViewStore((s) => s.setSort);
  const resetView = useViewStore((s) => s.resetView);

  const fields = useMemo<ViewField<T>[]>(() => {
    const enriched = defs.map((d, registryIndex) => {
      const prefs = stored?.[d.id];
      return {
        field: {
          ...d,
          visible: prefs?.visible ?? d.defaultVisible,
          width: prefs?.width ?? (d.defaultWidth === undefined ? undefined : uiPx(d.defaultWidth)),
          pinned: prefs?.pinned ?? false,
        } as ViewField<T>,
        orderKey: prefs?.order ?? 10_000 + registryIndex,
        registryIndex,
      };
    });
    enriched.sort((a, b) => a.orderKey - b.orderKey || a.registryIndex - b.registryIndex);
    return enriched.map((e) => e.field);
  }, [defs, stored]);

  /** Цикл сортировки по заголовку (двухстадийная ↑/↓, вердикт #4):
   *  чужое поле → asc; то же поле → смена направления. */
  const cycleSort = useCallback(
    (field: string) => {
      const next: ViewSort =
        sort?.field === field
          ? { field, dir: sort.dir === 'asc' ? 'desc' : 'asc' }
          : { field, dir: 'asc' };
      setSort(viewKey, next);
    },
    [sort, setSort, viewKey],
  );

  /** Коммит порядка колонок на отпускании drag (одна механика DataTable и
   *  TaskList, аудит #45 — была дословной копией в обоих): видимые в новом
   *  порядке + скрытые следом (их место сохраняется), видимость передаётся
   *  ТЕКУЩАЯ — applyOrder её не насилует (урок воскресающих скрытых полей,
   *  view-store). При наличии закреплённых колонок сохраняет их исходные
   *  слоты в `fields`, чтобы перестановка обычных колонок не ломала возврат
   *  закреплённой колонки на её прежнее место при откреплении (#1836). */
  const commitOrder = useCallback(
    (ids: string[]) => {
      const byId = new Map(fields.map((f) => [f.id, f] as const));
      const visibleInFields = fields.filter((f) => f.visible);
      const hasPinned = visibleInFields.some((f) => f.pinned);
      let nextVisibleIds: string[];
      if (!hasPinned) {
        nextVisibleIds = ids;
      } else {
        const nextPinned = ids.filter((id) => byId.get(id)?.pinned);
        const nextUnpinned = ids.filter((id) => !byId.get(id)?.pinned);
        let pIdx = 0;
        let uIdx = 0;
        nextVisibleIds = visibleInFields.map((f) =>
          f.pinned ? (nextPinned[pIdx++] ?? f.id) : (nextUnpinned[uIdx++] ?? f.id),
        );
      }
      applyOrder(
        viewKey,
        [...nextVisibleIds, ...fields.filter((f) => !f.visible).map((f) => f.id)].map((id) => ({
          id,
          visible: byId.get(id)?.visible ?? true,
        })),
      );
    },
    [applyOrder, viewKey, fields],
  );

  /** Множество id видимых полей для O(1)-проверки в карточках канбана (#1426). */
  const visibleIdSet = useMemo(
    () => new Set(fields.filter((f) => f.visible).map((f) => f.id)),
    [fields],
  );

  const widthSet = useMemo(
    () =>
      new Set(
        Object.entries(stored ?? {})
          .filter(([, prefs]) => prefs?.width !== undefined)
          .map(([id]) => id),
      ),
    [stored],
  );

  /** Видимые колонки в порядке отображения: сначала закреплённые слева
   *  (в своём относительном порядке), затем остальные. При откреплении
   *  колонка автоматически возвращается на исходную позицию по `order` (#1836). */
  const visibleFields = useMemo(() => {
    const visible = fields.filter((f) => f.visible);
    const pinned = visible.filter((f) => f.pinned);
    if (pinned.length === 0) return visible;
    const unpinned = visible.filter((f) => !f.pinned);
    return [...pinned, ...unpinned];
  }, [fields]);

  const pinnedCount = useMemo(
    () => visibleFields.reduce((acc, f) => acc + (f.pinned ? 1 : 0), 0),
    [visibleFields],
  );

  /** Параметры отображения таблицы вида с безопасными дефолтами (#1836). */
  const tablePrefs = useMemo(
    () => ({
      wrapText: rawTablePrefs?.wrapText ?? false,
    }),
    [rawTablePrefs],
  );

  const togglePin = useCallback(
    (id: string) => {
      const current = fields.find((f) => f.id === id);
      setFieldPinned(viewKey, id, !(current?.pinned ?? false));
    },
    [fields, setFieldPinned, viewKey],
  );

  return {
    fields,
    visibleFields,
    sort,
    /** Id полей, которым ширину задал человек (пресет хранит `width`):
     *  авто-раскладка колонок (#937) такие ширины не трогает. */
    widthSet,
    /** Есть ли хотя бы одна вручную заданная ширина колонки в этом виде. */
    hasManualWidths: widthSet.size > 0,
    /** Сколько видимых колонок сейчас закреплено слева. */
    pinnedCount,
    /** Параметры отображения таблицы (перенос текста). */
    tablePrefs,
    // Стабильная идентичность: предикат уходит в memo-компоненты карточек
    // (канбан на объёме), новая стрелка на каждый рендер ломала бы memo.
    isVisible: useCallback((id: string) => visibleIdSet.has(id), [visibleIdSet]),
    toggleField: (id: string, visible: boolean) => setFieldVisible(viewKey, id, visible),
    togglePin,
    unpinAll: () => unpinAllFields(viewKey),
    setWidth: (id: string, width: number) => setFieldWidth(viewKey, id, width),
    setWidths: (widths: Record<string, number>) => setFieldWidths(viewKey, widths),
    resetWidths: () => resetFieldWidths(viewKey),
    setWrapText: (value: boolean) => setTablePref(viewKey, 'wrapText', value),
    setOrder: (entries: { id: string; visible: boolean }[]) => applyOrder(viewKey, entries),
    commitOrder,
    cycleSort,
    reset: () => resetView(viewKey),
  };
}
