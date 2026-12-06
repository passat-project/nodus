import { useEffect, useMemo, useState } from 'react';
import type { SearchFacets, SearchMode, SearchSourceType } from '@nodus/contracts';

/** Поверхностное сравнение карт фасетов по ключам и числам (исключает лишние `setState`). */
function areFacetsEqual(a: SearchFacets['types'] | null, b: SearchFacets['types'] | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const keysA = Object.keys(a) as SearchSourceType[];
  const keysB = Object.keys(b) as SearchSourceType[];
  if (keysA.length !== keysB.length) return false;
  return keysA.every((k) => Object.hasOwn(b, k) && a[k] === b[k]);
}

/** Порог задержки скелетона умного поиска (> 300 мс, инвариант `AGENTS.md`: быстрые ответы не мигают). */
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

/** Параметры стабилизации фасетов при переключении табов внутри `mode=semantic` (#1269). */
export interface StableSemanticFacetsInput {
  /** Открыто ли окно поиска (при закрытии устаревший снимок очищается). */
  open: boolean;
  /** Ключ области поиска без фильтра по типам (`userId + q + projectId + period`). */
  scopeKey: string;
  /** Текущий запрошенный режим окна поиска. */
  activeMode: SearchMode;
  /** Режим, которым реально ответил сервер (`instant` при деградации). */
  responseMode: SearchMode;
  /** Идут ли в ответе устаревшие данные прошлого фильтра (`TanStack Query placeholderData`). */
  isPlaceholderData: boolean;
  /** Выбранные пользователем типы источников (пусто = «Все»). */
  types: readonly SearchSourceType[];
  /** Сырые фасеты из последнего ответа сервера. */
  facets: SearchFacets['types'];
  /** Разрешено ли сохранять эталонный снимок («Все» в свежем `mode=semantic`). */
  canCapture: boolean;
}

/**
 * Удерживает эталонные семантические фасеты при переключении табов в Умном поиске (#1269):
 * - при выборе конкретного типа сервер возвращает лексический `lexByType` для соседних типов —
 *   хук подставляет стабильный снимок «Все», исключая скачки/обнуление чипов;
 * - во время `isPlaceholderData` удерживает снимок и для только что кликнутого типа (не прыгает в 0);
 * - при закрытии окна (`!open`) или смене пользователя (`userId` в `scopeKey`) очищает снимок.
 */
export function useStableSemanticFacets(input: StableSemanticFacetsInput): SearchFacets['types'] {
  const currentUserId = input.scopeKey.split('\0')[0] ?? '';
  const [snapshot, setSnapshot] = useState<{
    key: string;
    facets: SearchFacets['types'];
  } | null>(null);
  const [lastStable, setLastStable] = useState<{
    userId: string;
    facets: SearchFacets['types'];
  } | null>(null);

  useEffect(() => {
    if (!input.open) {
      setSnapshot((prev) => (prev === null ? prev : null));
      setLastStable((prev) => (prev === null ? prev : null));
      return;
    }
    if (!input.canCapture) {
      // При смене области поиска (q/projectId/period/userId) сбрасываем устаревший эталон.
      setSnapshot((prev) => (prev !== null && prev.key !== input.scopeKey ? null : prev));
      return;
    }
    setSnapshot((prev) =>
      prev && prev.key === input.scopeKey && areFacetsEqual(prev.facets, input.facets)
        ? prev
        : { key: input.scopeKey, facets: input.facets },
    );
  }, [input.open, input.canCapture, input.scopeKey, input.facets]);

  const activeSnapshot = snapshot && snapshot.key === input.scopeKey ? snapshot : null;
  const activeLastStable = lastStable && lastStable.userId === currentUserId ? lastStable : null;

  const resolved = useMemo<SearchFacets['types']>(() => {
    if (!input.open || input.activeMode !== 'semantic' || input.responseMode !== 'semantic') {
      return input.facets;
    }
    if (input.isPlaceholderData) {
      // Во время перелёта нового GPU-запроса (смена таба, возврат на «Все», смена projectId/period)
      // удерживаем последние стабильные счётчики того же пользователя, не мигая нулями и не откатывая таб (#1269).
      return activeLastStable?.facets ?? activeSnapshot?.facets ?? input.facets;
    }
    if (input.types.length === 0 || !activeSnapshot) return input.facets;
    const selected = new Set<string>(input.types);
    const keys = new Set([...Object.keys(activeSnapshot.facets), ...Object.keys(input.facets)]);
    const merged: SearchFacets['types'] = {};
    for (const key of keys) {
      const type = key as SearchSourceType;
      const count = selected.has(key) ? input.facets[type] : activeSnapshot.facets[type];
      if (count !== undefined) merged[type] = count;
    }
    return merged;
  }, [
    input.open,
    input.activeMode,
    input.responseMode,
    input.types,
    input.isPlaceholderData,
    input.facets,
    activeSnapshot,
    activeLastStable,
  ]);

  useEffect(() => {
    if (!input.open || input.activeMode !== 'semantic') {
      setLastStable((prev) => (prev === null ? prev : null));
      return;
    }
    if (input.responseMode === 'semantic' && !input.isPlaceholderData) {
      setLastStable((prev) =>
        prev && prev.userId === currentUserId && areFacetsEqual(prev.facets, resolved)
          ? prev
          : { userId: currentUserId, facets: resolved },
      );
    }
  }, [
    input.open,
    input.activeMode,
    input.responseMode,
    input.isPlaceholderData,
    currentUserId,
    resolved,
  ]);

  return resolved;
}
