import { useEffect, useEffectEvent, useMemo, useState } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';

import { browserAllowsWarmup } from '../../../shared/lib/network-warmup.js';
import { useLastPresent } from '../../../shared/ui/panel/drawer-motion.js';

/** У окна есть и ось дат, и строки. Нельзя раскладывать старые строки на новой оси:
 *  при перелистывании это даёт кадр без встреч/броней даже с keepPreviousData. */
export function useCalendarWindow<T>(current: T, scope: string, waiting: boolean, failed: boolean) {
  const ready = useMemo(
    () => (waiting || failed ? null : { current, scope }),
    [current, scope, waiting, failed],
  );
  const last = useLastPresent(ready);
  const shown = last?.scope === scope ? last.current : null;
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!waiting) {
      setSlow(false);
      return;
    }
    const timer = window.setTimeout(() => setSlow(true), 300);
    return () => window.clearTimeout(timer);
  }, [waiting]);
  return {
    frame: shown ?? current,
    holding: !ready && !!shown,
    cold: !shown && waiting,
    slow: waiting && slow,
  };
}

/** Соседи нужны после остановки листания, а не на каждый промежуточный клик. */
export function useWarmCalendarWindows(
  key: string | null,
  load: (client: QueryClient) => Promise<unknown>,
) {
  const client = useQueryClient();
  const prefetch = useEffectEvent(load);
  useEffect(() => {
    if (!key || !browserAllowsWarmup()) return;
    const timer = window.setTimeout(() => {
      void prefetch(client).catch(() => undefined);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [client, key]);
}
