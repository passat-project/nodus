import { useEffect } from 'react';

import { useFileServersStore } from '../../../shared/desktop/file-servers-store.js';
import {
  desktopSyncFileServersPolicy,
  isDesktopShell,
} from '../../../shared/desktop/desktop-bridge.js';
import { useFileServersQuery } from '../api/file-servers.js';

/** Интервал фонового обновления 24-часового подписанного снимка политики серверов (6 часов). */
const POLICY_REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * Один запрос списка файловых серверов на сессию оболочки (#558, W15-01):
 * кладёт снимок в общий стор и передаёт подписанную политику серверов в Rust
 * (с периодическим фоновым обновлением, чтобы 24ч подпись не истекала без F5).
 */
export function FileServersSync() {
  const enabled = isDesktopShell();
  const query = useFileServersQuery(enabled, {
    refetchIntervalMs: enabled ? POLICY_REFRESH_INTERVAL_MS : undefined,
  });
  const setServers = useFileServersStore((s) => s.setServers);
  const reset = useFileServersStore((s) => s.reset);

  useEffect(() => {
    if (!enabled) {
      reset();
      return;
    }
    if (query.data) {
      setServers(query.data.servers);
      if (query.data.policySnapshot) {
        void desktopSyncFileServersPolicy(query.data.policySnapshot);
      }
    }
  }, [enabled, query.data, setServers, reset]);

  // Сбрасываем кэш файловых серверов только при размонтировании, без мигания на WS-обновлениях.
  useEffect(() => () => reset(), [reset]);

  return null;
}
