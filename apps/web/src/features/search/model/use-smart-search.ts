import { useEffect, useRef, useState } from 'react';
import type { SearchHint } from '@nodus/contracts';

/**
 * Пауза перед тихим авто-подхватом умного поиска при 0 точных совпадениях (паттерн Algolia Conservative, #1259)
 * и порог задержки скелетона (> 300 мс, инвариант `AGENTS.md`: быстрые ответы не мигают).
 */
export const AUTO_SMART_DELAY_MS = 450;
export const AUTO_SMART_MIN_QUERY_LEN = 3;
export const SMART_SKELETON_DELAY_MS = 300;

/**
 * Возвращает `true` только если `active` удерживается дольше `delayMs` — исключает
 * однокадровые вспышки скелетонов и лоадеров на быстрых ответах (< 300 мс, `AGENTS.md`).
 */
export function useDelayedFlag(active: boolean, delayMs: number): boolean {
  const [shown, setShown] = useState(false);

  useEffect(() => {
    if (!active) {
      setShown(false);
      return;
    }
    const timer = setTimeout(() => setShown(true), delayMs);
    return () => clearTimeout(timer);
  }, [active, delayMs]);

  return active && shown;
}

interface UseAutoSmartSearchParams {
  open: boolean;
  isSmartForCurrent: boolean;
  trimmedQuery: string;
  effectiveQuery: string;
  canSearch: boolean;
  semanticAvailable: boolean;
  isFetching: boolean;
  isError: boolean;
  hitsCount: number;
  hint: SearchHint | null;
  currentSearchKey: string;
  onAutoTrigger: (query: string) => void;
}

/**
 * Тихий авто-подхват умного поиска при 0 точных совпадениях (#1259):
 * - ждёт паузу 450 мс после остановки печати (запрос ≥ 3 символов);
 * - срабатывает строго 1 раз на комбинацию «запрос + фильтры» (не зацикливается);
 * - возвращает `markTried`, чтобы ручной запуск кнопки помечал запрос уже выполненным.
 */
export function useAutoSmartSearch({
  open,
  isSmartForCurrent,
  trimmedQuery,
  effectiveQuery,
  canSearch,
  semanticAvailable,
  isFetching,
  isError,
  hitsCount,
  hint,
  currentSearchKey,
  onAutoTrigger,
}: UseAutoSmartSearchParams) {
  /** Ключ «запрос + фильтры», для которого умный поиск уже сработал. */
  const triedKeyRef = useRef<string | null>(null);
  const triggerRef = useRef(onAutoTrigger);
  triggerRef.current = onAutoTrigger;

  // При закрытии окна сбрасываем историю авто-подхвата.
  useEffect(() => {
    if (!open) {
      triedKeyRef.current = null;
    }
  }, [open]);

  // Авто-подхват при 0 точных совпадениях после паузы печати 450 мс.
  useEffect(() => {
    if (
      !open ||
      isSmartForCurrent ||
      !semanticAvailable ||
      !canSearch ||
      isFetching ||
      isError ||
      hitsCount > 0 ||
      effectiveQuery !== trimmedQuery ||
      effectiveQuery.length < AUTO_SMART_MIN_QUERY_LEN ||
      hint === 'index_empty' ||
      hint === 'stopwords' ||
      triedKeyRef.current === currentSearchKey
    ) {
      return;
    }
    const timer = setTimeout(() => {
      triedKeyRef.current = currentSearchKey;
      triggerRef.current(trimmedQuery);
    }, AUTO_SMART_DELAY_MS);
    return () => clearTimeout(timer);
  }, [
    open,
    isSmartForCurrent,
    semanticAvailable,
    canSearch,
    isFetching,
    isError,
    hitsCount,
    effectiveQuery,
    trimmedQuery,
    hint,
    currentSearchKey,
  ]);

  return {
    /** Помечает текущую пару «запрос + фильтры» уже обработанной умным поиском. */
    markTried: (key: string) => {
      triedKeyRef.current = key;
    },
  };
}
