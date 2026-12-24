import type {
  CreateListExportBody,
  CreateListExportResult,
  ListExportStatus,
} from '@nodus/contracts';

import { api } from '../../api-client.js';
import { currentSessionEpoch } from '../../lib/session-epoch.js';
import { registerSessionReset } from '../../session-reset.js';

/**
 * Выгрузка CSV текущей выборки и колонок (#435): до 1000 строк — файл сразу
 * (done + подписанная ссылка выдачи), больше — фоновая очередь (queued +
 * exportId; статусы опрашиваются). Ссылка подписанная и публичная — скачивание
 * обычным <a download>, Content-Disposition с именем ставит сервер.
 */

const POLL_INTERVAL_MS = 3_000;
const POLL_MAX_ATTEMPTS = 200; // ~10 минут — дальше честная ошибка

/** Активные контроллеры отмены фоновых выгрузок текущей сессии. */
const activeExportControllers = new Set<AbortController>();

// При выходе или смене сессии прерываем все активные опросы выгрузки CSV.
registerSessionReset(() => {
  for (const controller of activeExportControllers) controller.abort();
  activeExportControllers.clear();
});

/** Ожидание между опросами статуса с мгновенной отменой по `AbortSignal`. */
function abortableDelay(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export function downloadByUrl(url: string): void {
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = '';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
}

/** Ожидает завершения фонового экспорта с контролем эпохи сессии и отменой по `AbortSignal`. */
async function waitForExport(
  id: string,
  startEpoch: number,
  signal: AbortSignal,
  onTick?: (status: ListExportStatus) => void,
): Promise<ListExportStatus | null> {
  for (let attempt = 0; attempt < POLL_MAX_ATTEMPTS; attempt += 1) {
    const waited = await abortableDelay(POLL_INTERVAL_MS, signal);
    if (!waited || signal.aborted || currentSessionEpoch() !== startEpoch) return null;
    const status = await api<ListExportStatus>(`/views/export/${id}`, { signal });
    if (signal.aborted || currentSessionEpoch() !== startEpoch) return null;
    onTick?.(status);
    if (status.status === 'done' || status.status === 'failed') return status;
  }
  return { status: 'failed', error: 'timeout' };
}

/** Заказ выгрузки: синхронный файл — готовая ссылка; фоновая — поллинг до
 *  done/failed; при сбросе сессии возвращает `{ kind: 'aborted' }` без побочных эффектов. */
export async function createListExport(
  body: CreateListExportBody,
): Promise<
  { kind: 'done'; url: string } | { kind: 'failed'; error: string } | { kind: 'aborted' }
> {
  const startEpoch = currentSessionEpoch();
  const controller = new AbortController();
  activeExportControllers.add(controller);
  try {
    const result = await api<CreateListExportResult>('/views/export', {
      method: 'POST',
      body,
      signal: controller.signal,
    });
    if (controller.signal.aborted || currentSessionEpoch() !== startEpoch) {
      return { kind: 'aborted' };
    }
    if (result.status === 'done') return { kind: 'done', url: result.url };
    const status = await waitForExport(result.exportId, startEpoch, controller.signal);
    if (status === null || controller.signal.aborted || currentSessionEpoch() !== startEpoch) {
      return { kind: 'aborted' };
    }
    return status.status === 'done'
      ? { kind: 'done', url: status.url }
      : { kind: 'failed', error: status.status === 'failed' ? status.error : 'unknown' };
  } catch (error) {
    if (controller.signal.aborted || currentSessionEpoch() !== startEpoch) {
      return { kind: 'aborted' };
    }
    throw error;
  } finally {
    activeExportControllers.delete(controller);
  }
}
