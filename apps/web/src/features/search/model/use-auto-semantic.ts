import { useEffect, useRef } from 'react';
import type { SearchHint, SearchMode, SearchSort, SearchSourceType } from '@nodus/contracts';

/**
 * Авто-подхват смыслового поиска при 0 точных совпадениях (паттерн Algolia Conservative, #1259):
 * запускается после короткой паузы для запросов от 3 символов, строго однократно на запрос+фильтры.
 */
export const AUTO_SEMANTIC_DELAY_MS = 400;
export const AUTO_SEMANTIC_MIN_QUERY_LEN = 3;

interface UseAutoSemanticParams {
  open: boolean;
  mode: SearchMode;
  trimmedQuery: string;
  effectiveQuery: string;
  canSearch: boolean;
  semanticAvailable: boolean;
  isFetching: boolean;
  isError: boolean;
  hitsCount: number;
  hint: SearchHint | null;
  types: readonly SearchSourceType[];
  projectId: string | null;
  period: string;
  sort: SearchSort;
  setQuery: (query: string) => void;
  setMode: (mode: SearchMode) => void;
  toggleMode: () => void;
  closeSearch: () => void;
  onImmediateQueryChange: (value: string | null) => void;
}

/**
 * Управляет переключением `instant ↔ semantic` и тихим авто-подхватом смыслового поиска
 * при 0 точных совпадениях (#1259):
 * - ручной запуск кнопкой / `Ctrl+Enter` сохраняется при редактировании запроса;
 * - авто-подхват срабатывает 1 раз на пару «запрос + фильтры» (не зацикливается, если
 *   пользователь выключил чип обратно) и мягко возвращает `instant` при новом вводе.
 */
export function useAutoSemantic({
  open,
  mode,
  trimmedQuery,
  effectiveQuery,
  canSearch,
  semanticAvailable,
  isFetching,
  isError,
  hitsCount,
  hint,
  types,
  projectId,
  period,
  sort,
  setQuery,
  setMode,
  toggleMode,
  closeSearch,
  onImmediateQueryChange,
}: UseAutoSemanticParams) {
  /** Флаг: смысловой режим был включён автоматически на 0 хитах (не вручную). */
  const autoSemanticActiveRef = useRef(false);
  /** Ключ «запрос + фильтры», для которого авто-подхват уже сработал или пользователь сам выключил semantic. */
  const autoSemanticTriedKeyRef = useRef<string | null>(null);

  const currentSearchKey = `${effectiveQuery}|${types.join(',')}|${projectId ?? ''}|${period}|${sort}`;

  // Сбрасываем служебные флаги авто-подхвата при закрытии диалога.
  useEffect(() => {
    if (!open) {
      autoSemanticActiveRef.current = false;
      autoSemanticTriedKeyRef.current = null;
    }
  }, [open]);

  // Авто-подхват смыслового поиска при 0 точных совпадениях (Algolia Conservative).
  useEffect(() => {
    if (
      !open ||
      mode !== 'instant' ||
      !semanticAvailable ||
      !canSearch ||
      isFetching ||
      isError ||
      hitsCount > 0 ||
      effectiveQuery !== trimmedQuery ||
      effectiveQuery.length < AUTO_SEMANTIC_MIN_QUERY_LEN ||
      hint === 'index_empty' ||
      hint === 'stopwords' ||
      autoSemanticTriedKeyRef.current === currentSearchKey
    ) {
      return;
    }
    const timer = setTimeout(() => {
      autoSemanticTriedKeyRef.current = currentSearchKey;
      autoSemanticActiveRef.current = true;
      onImmediateQueryChange(trimmedQuery);
      setMode('semantic');
    }, AUTO_SEMANTIC_DELAY_MS);
    return () => clearTimeout(timer);
  }, [
    open,
    mode,
    semanticAvailable,
    canSearch,
    isFetching,
    isError,
    hitsCount,
    effectiveQuery,
    trimmedQuery,
    hint,
    currentSearchKey,
    onImmediateQueryChange,
    setMode,
  ]);

  /** Явный запуск смыслового режима пользователем (кнопкой или `Ctrl+Enter`). */
  function activateSemanticManually() {
    if (!semanticAvailable) return;
    autoSemanticActiveRef.current = false;
    onImmediateQueryChange(trimmedQuery);
    setMode('semantic');
  }

  /** Переключение `instant ↔ semantic` по кнопке или `Ctrl+Enter`. */
  function handleToggleMode() {
    if (!semanticAvailable) return;
    if (mode === 'instant') {
      activateSemanticManually();
    } else {
      autoSemanticActiveRef.current = false;
      // Пользователь осознанно выключил смысловой режим — не включаем обратно на том же запросе.
      autoSemanticTriedKeyRef.current = currentSearchKey;
      onImmediateQueryChange(null);
      toggleMode();
    }
  }

  /** Правка текста запроса: авто-включённый `semantic` мягко возвращаем в быстрый `instant`. */
  function handleQueryChange(value: string) {
    onImmediateQueryChange(null);
    if (autoSemanticActiveRef.current) {
      autoSemanticActiveRef.current = false;
      setMode('instant');
    }
    setQuery(value);
  }

  /** Крестик в шапке: очищает непустой запрос либо закрывает пустое окно. */
  function handleClearOrClose() {
    if (trimmedQuery !== '') {
      handleQueryChange('');
    } else {
      closeSearch();
    }
  }

  return {
    activateSemanticManually,
    handleToggleMode,
    handleQueryChange,
    handleClearOrClose,
  };
}
