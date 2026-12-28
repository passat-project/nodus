import { VIEW_UI_FIELD_KEYS, type ListEntity } from '@nodus/contracts';

import { listFieldOfColumn } from './list-ext/list-ext-query.js';
import type { FilterColumnsBridge } from './use-filter-workspace.js';
import { useViewStore } from './view-store.js';

/** Набор UI-ключей полей таблицы/карточки канбана, разрешённых в `SavedView.columns` (#1925). */
const VIEW_UI_FIELD_KEY_SET: ReadonlySet<string> = new Set(VIEW_UI_FIELD_KEYS);

/** Минимальное описание поля реестра колонок для моста с `useViewStore`. */
export interface ColumnDefLike {
  id: string;
  defaultVisible?: boolean;
}

/**
 * Создаёт мост синхронизации колонок таблицы и полей карточки канбана (`FilterColumnsBridge`, C8, #1925)
 * между `useFilterWorkspace` и `useViewStore`:
 * - `snapshotColumns` снимает текущий упорядоченный список видимых полей (серверных и, при
 *   `allowUiFields`, UI-полей таблицы/карточки канбана);
 * - `applyColumns` применяет набор полей сохранённого фильтра (с поддержкой алиасов);
 * - `snapshotLocalColumns` / `restoreLocalColumns` сохраняют и откатывают все локальные `f.id`.
 */
export function createViewStoreColumnsBridge(
  viewKey: string,
  entity: ListEntity,
  allFields: readonly ColumnDefLike[],
  aliases?: Readonly<Record<string, string>>,
  options?: {
    /** Включать ли UI-поля из `VIEW_UI_FIELD_KEYS` (для списка задач и карточек канбана, #1925). */
    allowUiFields?: boolean;
  },
): FilterColumnsBridge {
  const allowUiFields = options?.allowUiFields ?? false;
  const reverseAliases = new Map<string, string>();
  if (aliases) {
    for (const [localId, serverId] of Object.entries(aliases)) {
      if (!reverseAliases.has(serverId)) reverseAliases.set(serverId, localId);
    }
  }

  /** Возвращает все поля таблицы/карточки в текущем сохранённом порядке с флагом видимости,
   *  включая уже сохранённые `cf.*`-ключи до загрузки `custom-fields/definitions` (#1925). */
  const orderedSnapshot = () => {
    const prefs = useViewStore.getState().views[viewKey] ?? {};
    const known = new Set(allFields.map((f) => f.id));
    const withOrder = allFields.map((f, idx) => ({
      id: f.id,
      visible: prefs[f.id]?.visible ?? f.defaultVisible ?? true,
      order: prefs[f.id]?.order ?? idx,
    }));
    let extraOrder = allFields.length;
    for (const [id, pref] of Object.entries(prefs)) {
      if (!known.has(id) && id.startsWith('cf.')) {
        withOrder.push({
          id,
          visible: pref.visible ?? false,
          order: pref.order ?? extraOrder++,
        });
      }
    }
    withOrder.sort((a, b) => a.order - b.order);
    return withOrder;
  };

  /** Атомарно применяет порядок и видимость локальных колонок/полей в `useViewStore`,
   *  сохраняя `cf.*`-поля даже при холодном открытии до прихода `definitions` (#1925). */
  const applyLocalIds = (localIds: readonly string[]) => {
    const prefs = useViewStore.getState().views[viewKey] ?? {};
    const visible = new Set<string>(localIds);
    const byId = new Map(allFields.map((f) => [f.id, f]));
    const added = new Set<string>();
    const layout: { id: string; visible: boolean }[] = [];
    for (const id of localIds) {
      if (added.has(id)) continue;
      if (byId.has(id) || id.startsWith('cf.')) {
        added.add(id);
        layout.push({ id, visible: true });
      }
    }
    for (const f of allFields) {
      if (!added.has(f.id)) {
        added.add(f.id);
        layout.push({ id: f.id, visible: false });
      }
    }
    for (const id of Object.keys(prefs)) {
      if (!added.has(id) && id.startsWith('cf.')) {
        added.add(id);
        layout.push({ id, visible: visible.has(id) });
      }
    }
    useViewStore.getState().applyColumnsLayout(viewKey, layout);
  };

  return {
    snapshotColumns: () =>
      orderedSnapshot().flatMap((item) => {
        if (!item.visible) return [];
        const aliased = aliases?.[item.id] ?? item.id;
        const listField = listFieldOfColumn(aliased, entity);
        if (listField !== null) return [listField];
        return allowUiFields && VIEW_UI_FIELD_KEY_SET.has(aliased) ? [aliased] : [];
      }),
    applyColumns: (fieldIds) => applyLocalIds(fieldIds.map((id) => reverseAliases.get(id) ?? id)),
    snapshotLocalColumns: () =>
      orderedSnapshot()
        .filter((item) => item.visible)
        .map((item) => item.id),
    restoreLocalColumns: applyLocalIds,
  };
}
