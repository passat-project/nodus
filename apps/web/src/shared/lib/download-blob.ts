import { apiBlob } from '../api-client.js';
import { currentSessionEpoch } from './session-epoch.js';
import { registerSessionReset } from '../session-reset.js';

/** Активные контроллеры отмены бинарных выгрузок текущей сессии. */
const activeBlobExportControllers = new Set<AbortController>();

// При смене или завершении сессии прерываем все активные бинарные выгрузки.
registerSessionReset(() => {
  for (const controller of activeBlobExportControllers) controller.abort();
  activeBlobExportControllers.clear();
});

/**
 * Безопасное скачивание `Blob` через временный `ObjectURL` с отложенным `revokeObjectURL`
 * (1 сек) — предотвращает обрыв загрузки в WebView2 (`apps/desktop`, #1466).
 */
export function downloadBlobFile(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}

/**
 * Сессионно-изолированная выгрузка бинарного файла через `POST` + `apiBlob`:
 * отменяет сетевой запрос при `resetSessionState()` и подавляет скачивание
 * при смене эпохи сессии (возвращает `'aborted'`).
 */
export async function downloadSessionApiBlob(
  path: string,
  body: unknown,
  fallbackFileName: string,
): Promise<'done' | 'aborted'> {
  const startEpoch = currentSessionEpoch();
  const controller = new AbortController();
  activeBlobExportControllers.add(controller);
  try {
    const { blob, fileName } = await apiBlob(path, {
      method: 'POST',
      body,
      signal: controller.signal,
    });
    if (controller.signal.aborted || currentSessionEpoch() !== startEpoch) {
      return 'aborted';
    }
    downloadBlobFile(blob, fileName || fallbackFileName);
    return 'done';
  } catch (error) {
    if (controller.signal.aborted || currentSessionEpoch() !== startEpoch) {
      return 'aborted';
    }
    throw error;
  } finally {
    activeBlobExportControllers.delete(controller);
  }
}
