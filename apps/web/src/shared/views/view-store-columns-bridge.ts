import type { ListEntity } from '@nodus/contracts';

import { listFieldOfColumn } from './list-ext/list-ext-query.js';
import type { FilterColumnsBridge } from './use-filter-workspace.js';
import { useViewStore } from './view-store.js';

/** Минимальное описание поля реестра колонок для моста с `useViewStore`. */
export interface ColumnDefLike {
  id: string;
  defaultVisible?: boolean;
}

/**
 * Создаёт мост синхронизации колонок таблицы (`FilterColumnsBridge`, C8) между
 * `useFilterWorkspace` и `useViewStore`:
 * - `snapshotColumns` снимает текущий упорядоченный список видимых серверных колонок;
 * - `applyColumns` применяет набор серверных колонок фильтра (с поддержкой алиасов);
 * - `snapshotLocalColumns` / `restoreLocalColumns` сохраняют и откатывают все локальные `f.id` (вкл. клиентские).
 */
export function createViewStoreColumnsBridge(
  viewKey: string,
  entity: ListEntity,
  allFields: readonly ColumnDefLike[],
  aliases?: Readonly<Record<string, string>>,
): FilterColumnsBridge {
  const reverseAliases = new Map<string, string>();
  if (aliases) {
    for (const [localId, serverId] of Object.entries(aliases)) {
      if (!reverseAliases.has(serverId)) reverseAliases.set(serverId, localId);
    }
  }

  /** Возвращает все поля таблицы в текущем сохранённом порядке с флагом видимости. */
  const orderedSnapshot = () => {
    const prefs = useViewStore.getState().views[viewKey] ?? {};
    const withOrder = allFields.map((f, idx) => ({
      id: f.id,
      visible: prefs[f.id]?.visible ?? f.defaultVisible ?? true,
      order: prefs[f.id]?.order ?? idx,
    }));
    withOrder.sort((a, b) => a.order - b.order);
    return withOrder;
  };

  /** Применяет порядок и видимость локальных колонок таблицы в `useViewStore`. */
  const applyLocalIds = (localIds: readonly string[]) => {
    const visible = new Set<string>(localIds);
    const byId = new Map(allFields.map((f) => [f.id, f]));
    const ordered = [
      ...localIds.flatMap((id) => byId.get(id) ?? []),
      ...allFields.filter((f) => !visible.has(f.id)),
    ];
    const store = useViewStore.getState();
    store.applyOrder(
      viewKey,
      ordered.map((f) => ({ id: f.id, visible: visible.has(f.id) })),
    );
    // `applyOrder` сохраняет прежнюю видимость при drag-n-drop, поэтому при переключении
    // колонок фильтра (и откате к базовому набору) явно фиксируем `visible` для каждого поля.
    for (const f of ordered) {
      store.setFieldVisible(viewKey, f.id, visible.has(f.id));
    }
  };

  return {
    snapshotColumns: () =>
      orderedSnapshot().flatMap((item) => {
        if (!item.visible) return [];
        const aliased = aliases?.[item.id] ?? item.id;
        const listField = listFieldOfColumn(aliased, entity);
        return listField === null ? [] : [listField];
      }),
    applyColumns: (fieldIds) => applyLocalIds(fieldIds.map((id) => reverseAliases.get(id) ?? id)),
    snapshotLocalColumns: () =>
      orderedSnapshot()
        .filter((item) => item.visible)
        .map((item) => item.id),
    restoreLocalColumns: applyLocalIds,
  };
}
