import { useEffect, useState } from 'react';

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
