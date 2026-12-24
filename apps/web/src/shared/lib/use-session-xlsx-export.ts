import { useCallback, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ui } from '@nodus/contracts';

import { currentSessionEpoch } from './session-epoch.js';

/**
 * Единый хук серверной выгрузки `.xlsx` для `DashboardCanvas` (Отчёты, Главная,
 * вкладка отчёта в карточке проекта): защищает от параллельных дублей (`inFlightRef`),
 * управляет `exportPending` и тихо снимает тост при смене/выходе из сессии.
 */
export function useSessionXlsxExport<TOptions>(
  execute: ((options?: TOptions) => Promise<'done' | 'aborted'>) | undefined,
) {
  const inFlightRef = useRef(false);
  const [exportPending, setExportPending] = useState(false);

  const exportXlsx = useCallback(
    async (options?: TOptions) => {
      if (!execute || inFlightRef.current) return;
      inFlightRef.current = true;
      setExportPending(true);
      const startEpoch = currentSessionEpoch();
      const toastId = toast.message(ui.reports.header.exportingToast);
      try {
        const outcome = await execute(options);
        if (outcome === 'aborted' || currentSessionEpoch() !== startEpoch) {
          toast.dismiss(toastId);
          return;
        }
        toast.success(ui.reports.header.exportedToast, { id: toastId });
      } catch {
        if (currentSessionEpoch() !== startEpoch) {
          toast.dismiss(toastId);
          return;
        }
        toast.error(ui.reports.header.exportError, { id: toastId });
      } finally {
        inFlightRef.current = false;
        setExportPending(false);
      }
    },
    [execute],
  );

  return {
    exportXlsx: execute ? exportXlsx : undefined,
    exportPending,
  };
}
