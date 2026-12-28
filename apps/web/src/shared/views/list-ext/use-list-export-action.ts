import { useCallback } from 'react';
import type { CreateListExportBody, Permission } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { toast } from 'sonner';

import { useAuthStore } from '../../auth-store.js';
import { currentSessionEpoch } from '../../lib/session-epoch.js';
import { createListExport, downloadByUrl } from './list-export-flow.js';

/**
 * Действие «Выгрузить CSV» (#435): до 1000 строк файл приходит сразу — тихий
 * тост и скачивание; больше — фоновая очередь, скромный тост со статусом по
 * поллингу (готов — скачивание, отказ — ошибка). Новых паттернов нет: те же
 * тосты sonner, что у остальных фоновых операций портала.
 * Если передано `requiredPermission` (#1961), при отсутствии права у текущего
 * пользователя возвращает `undefined`, чтобы скрыть кнопку экспорта в UI.
 */
export function useListExportAction(): (body: CreateListExportBody) => Promise<void>;
export function useListExportAction(
  requiredPermission: Permission | undefined,
): ((body: CreateListExportBody) => Promise<void>) | undefined;
export function useListExportAction(requiredPermission?: Permission) {
  const allowed = useAuthStore(
    (s) =>
      requiredPermission === undefined ||
      (s.user?.permissions.includes(requiredPermission) ?? false),
  );
  const runExport = useCallback(async (body: CreateListExportBody) => {
    const startEpoch = currentSessionEpoch();
    const t = ui.lists.export;
    const toastId = toast.loading(t.preparing);
    try {
      const result = await createListExport(body);
      if (result.kind === 'aborted' || currentSessionEpoch() !== startEpoch) {
        toast.dismiss(toastId);
        return;
      }
      if (result.kind === 'done') {
        downloadByUrl(result.url);
        toast.success(t.ready, { id: toastId, description: t.downloadHint });
        return;
      }
      toast.error(t.failed, { id: toastId, description: result.error });
    } catch {
      if (currentSessionEpoch() !== startEpoch) {
        toast.dismiss(toastId);
        return;
      }
      toast.error(t.failed, { id: toastId });
    }
  }, []);
  return allowed ? runExport : undefined;
}
