import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { TableViewPrefs, ViewFieldPrefs, ViewSort } from '@nodus/contracts';

import { viewsEnvelopeSchema, zodPersistMerge } from '../lib/persist-zod.js';
import { useAuthStore } from '../auth-store.js';

/**
 * Персональные настройки представлений всех модулей (схема — contracts
 * viewPresetSchema; на проде — API персонализации, §10.5). Ключ вида:
 * '<module>.<view>' ('tasks.list', 'tasks.kanban', 'letters.list'…).
 * sorts — активная сортировка списка (концепт #4: одна колонка, ↑/↓).
 * tablePrefs — параметры отображения таблицы вида (перенос текста `wrapText`;
 * закрепление `pinned` хранится на уровне колонки в `views`, #1836).
 *
 * Хранение — ключ НА ПОЛЬЗОВАТЕЛЯ (`nodus-views-v2:<userId>`, #876/AUD-005):
 * на общем компьютере настройка колонок одного сотрудника не применяется
 * другому. Общий ключ `nodus-views-v2` (без пользователя) больше не читается —
 * legacy-значение игнорируется и вычищается при сбросе сессии.
 */
interface ViewState {
  views: Record<string, Record<string, ViewFieldPrefs>>;
  sorts: Record<string, ViewSort>;
  tablePrefs: Record<string, TableViewPrefs>;
  setFieldVisible: (view: string, field: string, visible: boolean) => void;
  setFieldWidth: (view: string, field: string, width: number) => void;
  /** Атомарно обновляет ширины сразу нескольких колонок (например, `Shift + drag` с соседом). */
  setFieldWidths: (view: string, widths: Record<string, number>) => void;
  /** Закрепляет или открепляет конкретную колонку слева, не меняя её `order` (#1836). */
  setFieldPinned: (view: string, field: string, pinned: boolean) => void;
  /** Открепляет все закреплённые колонки вида (#1836). */
  unpinAllFields: (view: string) => void;
  /** Сбрасывает только ручные ширины колонок вида, сохраняя состав, порядок и сортировку (#1836). */
  resetFieldWidths: (view: string) => void;
  /** Обновляет параметр отображения таблицы вида (`wrapText`, #1836). */
  setTablePref: <K extends keyof TableViewPrefs>(
    view: string,
    key: K,
    value: TableViewPrefs[K],
  ) => void;
  /** Порядок колонок (drag за заголовок): entries — ПОЛНЫЙ список полей вида
   *  (видимые в новом порядке + скрытые следом) с их ТЕКУЩЕЙ видимостью.
   *  Видимость НЕ насилуется: сохранённая побеждает, без сохранённой —
   *  текущая из реестра (урок 15.09.2026: дефолт visible:true воскрешал
   *  все скрытые по умолчанию поля на первом drag колонки). */
  applyOrder: (view: string, entries: { id: string; visible: boolean }[]) => void;
  /** Атомарно применяет и порядок, и явную видимость колонок за одну запись в `localStorage`
   *  (переключение сохранённого вида с колонками и откат к базовому набору). */
  applyColumnsLayout: (view: string, entries: { id: string; visible: boolean }[]) => void;
  setSort: (view: string, sort: ViewSort) => void;
  resetView: (view: string) => void;
}

const STORE_NAME = 'nodus-views-v2';
const USERLESS_KEY = 'anonymous';

/** Ключ настроек колонок конкретного пользователя (#876): без пользователя —
 *  только до входа (`anonymous`); legacy-ключ без суффикса не читается. */
export function viewsStorageKey(userId: string | null): string {
  return `${STORE_NAME}:${userId ?? USERLESS_KEY}`;
}

type PersistedViewSlice = Pick<ViewState, 'views' | 'sorts' | 'tablePrefs'>;

const userScopedStorage = createJSONStorage<PersistedViewSlice>(() => ({
  getItem: () => localStorage.getItem(viewsStorageKey(useAuthStore.getState().user?.id ?? null)),
  setItem: (_name: string, value: string) =>
    localStorage.setItem(viewsStorageKey(useAuthStore.getState().user?.id ?? null), value),
  removeItem: () =>
    localStorage.removeItem(viewsStorageKey(useAuthStore.getState().user?.id ?? null)),
}));

export const useViewStore = create<ViewState>()(
  persist(
    (set) => ({
      views: {},
      sorts: {},
      tablePrefs: {},
      setFieldVisible: (view, field, visible) =>
        set((s) => ({
          views: {
            ...s.views,
            [view]: { ...s.views[view], [field]: { ...s.views[view]?.[field], visible } },
          },
        })),
      setFieldWidth: (view, field, width) =>
        set((s) => ({
          views: {
            ...s.views,
            [view]: {
              ...s.views[view],
              [field]: { visible: true, ...s.views[view]?.[field], width },
            },
          },
        })),
      setFieldWidths: (view, widths) =>
        set((s) => {
          const prevView = s.views[view] ?? {};
          const nextView: Record<string, ViewFieldPrefs> = { ...prevView };
          for (const [field, width] of Object.entries(widths)) {
            nextView[field] = { visible: true, ...prevView[field], width };
          }
          return { views: { ...s.views, [view]: nextView } };
        }),
      setFieldPinned: (view, field, pinned) =>
        set((s) => {
          const prev = s.views[view]?.[field];
          const nextField: ViewFieldPrefs = {
            visible: true,
            ...prev,
            ...(pinned ? { pinned: true } : {}),
          };
          if (!pinned) delete nextField.pinned;
          return {
            views: {
              ...s.views,
              [view]: { ...s.views[view], [field]: nextField },
            },
          };
        }),
      unpinAllFields: (view) =>
        set((s) => {
          const prevView = s.views[view];
          if (!prevView) return s;
          let changed = false;
          const nextView: Record<string, ViewFieldPrefs> = {};
          for (const [fieldId, prefs] of Object.entries(prevView)) {
            if (prefs.pinned) {
              changed = true;
              const copy: ViewFieldPrefs = { ...prefs };
              delete copy.pinned;
              nextView[fieldId] = copy;
            } else {
              nextView[fieldId] = prefs;
            }
          }
          if (!changed) return s;
          return { views: { ...s.views, [view]: nextView } };
        }),
      resetFieldWidths: (view) =>
        set((s) => {
          const prevView = s.views[view];
          if (!prevView) return s;
          let changed = false;
          const nextView: Record<string, ViewFieldPrefs> = {};
          for (const [fieldId, prefs] of Object.entries(prevView)) {
            if (prefs.width !== undefined) {
              changed = true;
              nextView[fieldId] = {
                visible: prefs.visible,
                ...(prefs.order !== undefined ? { order: prefs.order } : {}),
                ...(prefs.pinned ? { pinned: true } : {}),
              };
            } else {
              nextView[fieldId] = prefs;
            }
          }
          if (!changed) return s;
          return { views: { ...s.views, [view]: nextView } };
        }),
      setTablePref: (view, key, value) =>
        set((s) => ({
          tablePrefs: {
            ...s.tablePrefs,
            [view]: { ...s.tablePrefs[view], [key]: value },
          },
        })),
      applyOrder: (view, entries) =>
        set((s) => ({
          views: {
            ...s.views,
            [view]: {
              ...s.views[view],
              ...Object.fromEntries(
                entries.map((e, i) => [
                  e.id,
                  {
                    visible: e.visible,
                    ...s.views[view]?.[e.id],
                    order: i,
                  } satisfies ViewFieldPrefs,
                ]),
              ),
            },
          },
        })),
      applyColumnsLayout: (view, entries) =>
        set((s) => ({
          views: {
            ...s.views,
            [view]: {
              ...s.views[view],
              ...Object.fromEntries(
                entries.map((e, i) => [
                  e.id,
                  {
                    ...s.views[view]?.[e.id],
                    visible: e.visible,
                    order: i,
                  } satisfies ViewFieldPrefs,
                ]),
              ),
            },
          },
        })),
      setSort: (view, sort) => set((s) => ({ sorts: { ...s.sorts, [view]: sort } })),
      resetView: (view) =>
        set((s) => {
          const next = { ...s.views };
          delete next[view];
          const nextSorts = { ...s.sorts };
          delete nextSorts[view];
          const nextTablePrefs = { ...s.tablePrefs };
          delete nextTablePrefs[view];
          return { views: next, sorts: nextSorts, tablePrefs: nextTablePrefs };
        }),
    }),
    {
      name: STORE_NAME,
      version: 1,
      storage: userScopedStorage,
      partialize: (state) => ({
        views: state.views,
        sorts: state.sorts,
        tablePrefs: state.tablePrefs,
      }),
      merge: zodPersistMerge<ViewState>(viewsEnvelopeSchema),
    },
  ),
);

/** Кэш настроек колонок ИМЕННО этого пользователя (не через rehydrate:
 *  очистка перед rehydrate записала бы пустой envelope в ключ нового
 *  пользователя и стёрла его кэш — та же гонка, что в ui-prefs). */
export function readScopedViews(userId: string | null): PersistedViewSlice {
  try {
    const raw = localStorage.getItem(viewsStorageKey(userId));
    if (!raw) return { views: {}, sorts: {}, tablePrefs: {} };
    const parsed = JSON.parse(raw) as { state?: unknown };
    const envelope = viewsEnvelopeSchema.safeParse(parsed.state);
    return envelope.success
      ? {
          views: envelope.data.views,
          sorts: envelope.data.sorts,
          tablePrefs: envelope.data.tablePrefs,
        }
      : { views: {}, sorts: {}, tablePrefs: {} };
  } catch {
    return { views: {}, sorts: {}, tablePrefs: {} };
  }
}

/** Сброс сессии (AUD-005): legacy-ключ без пользователя больше не читается,
 *  но личные данные в нём остались — убираем. Ключи пользователей не трогаем:
 *  чужой не применится, а повторный вход должен быть быстрым. */
export function clearLegacyViewsStorage(): void {
  try {
    // Только ровно legacy-имя: `nodus-views-v2:<userId>` — это кэш людей.
    localStorage.removeItem(STORE_NAME);
  } catch {
    // localStorage недоступен (приватный режим) — чистить нечего.
  }
}
