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
 * - `applyColumns` применяет набор колонок фильтра (с последующим откатом через `baseColumnsRef`).
 */
export function createViewStoreColumnsBridge(
  viewKey: string,
  entity: ListEntity,
  allFields: readonly ColumnDefLike[],
): FilterColumnsBridge {
  return {
    snapshotColumns: () => {
      const prefs = useViewStore.getState().views[viewKey] ?? {};
      const withOrder = allFields.map((f, idx) => ({
        id: f.id,
        visible: prefs[f.id]?.visible ?? f.defaultVisible ?? true,
        order: prefs[f.id]?.order ?? idx,
      }));
      withOrder.sort((a, b) => a.order - b.order);
      return withOrder
        .filter((item) => item.visible && listFieldOfColumn(item.id, entity) !== null)
        .map((item) => listFieldOfColumn(item.id, entity)!);
    },
    applyColumns: (fieldIds) => {
      const visible = new Set<string>(fieldIds);
      const byId = new Map(allFields.map((f) => [f.id, f]));
      const ordered = [
        ...fieldIds.flatMap((id) => byId.get(id) ?? []),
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
    },
  };
}
