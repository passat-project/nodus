import type { DashboardDocumentV2 } from '@nodus/contracts';
import { useEffect, useRef } from 'react';

/** Черновик несохранённого редактирования полотна (#1538): переживает
 *  размонтирование страницы (переход на другую вкладку оболочки) в рамках
 *  сессии браузера; хранит историю для Undo и признака dirty. */
const KEY_PREFIX = 'nodus-dashboard-draft-v1:';

export interface StoredDashboardDraft {
  /** При загрузке требуется не-null (см. loadDashboardDraft). */
  history: {
    draft: DashboardDocumentV2 | null;
    past: DashboardDocumentV2[];
    future: DashboardDocumentV2[];
  };
  baseRevision: number;
  savedAt: string;
}

function storageKey(dashboardId: string): string {
  return KEY_PREFIX + dashboardId;
}

export function saveDashboardDraft(
  dashboardId: string,
  history: {
    draft: DashboardDocumentV2 | null;
    past: DashboardDocumentV2[];
    future: DashboardDocumentV2[];
  },
  baseRevision: number,
): void {
  try {
    const payload: StoredDashboardDraft = {
      history: { draft: history.draft, past: history.past, future: history.future },
      baseRevision,
      savedAt: new Date().toISOString(),
    };
    sessionStorage.setItem(storageKey(dashboardId), JSON.stringify(payload));
  } catch {
    // Переполнение/приватный режим — черновик просто не переживёт вкладку.
  }
}

export function loadDashboardDraft(dashboardId: string): StoredDashboardDraft | null {
  try {
    const raw = sessionStorage.getItem(storageKey(dashboardId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredDashboardDraft;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !parsed.history?.draft ||
      parsed.history.draft.schemaVersion !== 2 ||
      !Array.isArray(parsed.history.past) ||
      !Array.isArray(parsed.history.future) ||
      typeof parsed.baseRevision !== 'number'
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearDashboardDraft(dashboardId: string): void {
  try {
    sessionStorage.removeItem(storageKey(dashboardId));
  } catch {
    // no-op
  }
}

/**
 * Подписывает редактор на персистентность черновика (#1538). При смене
 * `dashboardId` (переключение отчёта через дерево без перемонтажа) —
 * восстановление черновика нового полотна вместо записи старого; при обычных
 * изменениях — запись в sessionStorage. `applyRestored` вводит редактор в
 * режим правки с восстановленной историей.
 */
export function useDashboardDraftPersistence(
  dashboardId: string | undefined,
  isEditing: boolean,
  baseRevision: number,
  history: StoredDashboardDraft['history'] | null,
  applyRestored: (saved: StoredDashboardDraft) => void,
  onSwitchEmpty?: () => void,
): void {
  // Для какого ключа черновик уже восстановлен (загрузка один раз на ключ).
  const restoredForRef = useRef<string | undefined>(undefined);
  // Храним колбэки в ref, чтобы их пересоздание на рендерах не перезаписывало sessionStorage вхолостую (#1538).
  const callbacksRef = useRef({ applyRestored, onSwitchEmpty });
  callbacksRef.current = { applyRestored, onSwitchEmpty };

  useEffect(() => {
    if (!dashboardId) return;
    if (restoredForRef.current !== dashboardId) {
      const hadPrevious = restoredForRef.current !== undefined;
      restoredForRef.current = dashboardId;
      const saved = loadDashboardDraft(dashboardId);
      // Черновик нового полотна подменяет состояние ре-рендером — запись
      // старого под новый ключ в этом проходе не выполняется.
      if (saved) {
        callbacksRef.current.applyRestored(saved);
        return;
      }
      if (hadPrevious) {
        callbacksRef.current.onSwitchEmpty?.();
        return;
      }
    }
    if (isEditing && history?.draft) {
      saveDashboardDraft(dashboardId, history, baseRevision);
    }
  }, [dashboardId, isEditing, baseRevision, history]);
}
