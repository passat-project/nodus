import {
  downloadEntrySchema,
  fileServersPolicySnapshotSchema,
  type DownloadEntry,
  type DownloadProgressEvent,
  type DownloadStartedEvent,
  type FileServersPolicySnapshot,
} from '@nodus/contracts';

import { getDesktopBridge } from './desktop-bridge-global.js';

/**
 * Файлы и пути через мост: UNC-команды файлового сервера (#558, W15-01) и реестр
 * загрузок оболочки (#1038, #1358, W15-09). Секция вынесена из desktop-bridge (лимит
 * строк, I5); фан-аут живых событий старта/прогресса/финиша — здесь, мост
 * дёргает их из `bindDesktopShellEvents`.
 */

/**
 * Итог команды пути (#558): `done` — оболочка открыла/показала; `unavailable`
 * — браузер или старая оболочка без актуального протокола команд (веб оставляет
 * «Скопировать путь»); `error` — стабильный код отказа Rust (`not_found`,
 * `server_not_allowed`, `reveal_only`, …) для понятного сообщения.
 */
export type DesktopUncPathResult =
  { status: 'done' } | { status: 'unavailable' } | { status: 'error'; code: string };

/**
 * Итог открытия скачанного файла (#1358, W15-07): `done` — системное приложение
 * открыло файл; `reveal_only` — формат не входит в разрешённый перечень прямого
 * открытия; `error` — файл удалён/перемещён/не открылся; `unavailable` — браузер
 * или старая оболочка без команды `downloadOpen`.
 */
export type DesktopDownloadOpenResult =
  { status: 'done' } | { status: 'reveal_only' } | { status: 'error' } | { status: 'unavailable' };

/** Есть ли в установленной оболочке актуальные команды пути (с доверенной политикой серверов). */
export function desktopPathCommandsAvailable(): boolean {
  const bridge = getDesktopBridge();
  return (
    bridge !== null &&
    typeof bridge.openUncPath === 'function' &&
    typeof bridge.revealUncPath === 'function' &&
    typeof bridge.syncFileServersPolicy === 'function'
  );
}

function errorCodeFrom(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  return 'unknown';
}

/**
 * Передать в оболочку подписанный снимок разрешённых файловых серверов (W15-01).
 * Оболочка проверяет криптографическую подпись и срок действия самостоятельно.
 */
export async function desktopSyncFileServersPolicy(
  snapshot: FileServersPolicySnapshot,
): Promise<boolean> {
  const bridge = getDesktopBridge();
  if (!bridge || typeof bridge.syncFileServersPolicy !== 'function') return false;
  const parsed = fileServersPolicySnapshotSchema.safeParse(snapshot);
  if (!parsed.success) return false;
  try {
    await bridge.syncFileServersPolicy(parsed.data);
    return true;
  } catch {
    return false;
  }
}

/**
 * Открыть файл с сетевого сервера системным приложением (#558, W15-01).
 * Оболочка сверяет путь с доверенной политикой серверов и разрешённым перечнем форматов.
 */
export async function desktopOpenUncPath(path: string): Promise<DesktopUncPathResult> {
  if (!desktopPathCommandsAvailable()) return { status: 'unavailable' };
  const bridge = getDesktopBridge();
  if (!bridge?.openUncPath) return { status: 'unavailable' };
  try {
    await bridge.openUncPath(path);
    return { status: 'done' };
  } catch (error) {
    return { status: 'error', code: errorCodeFrom(error) };
  }
}

/** Показать файл в проводнике с выделением (#558, W15-01). */
export async function desktopRevealUncPath(path: string): Promise<DesktopUncPathResult> {
  if (!desktopPathCommandsAvailable()) return { status: 'unavailable' };
  const bridge = getDesktopBridge();
  if (!bridge?.revealUncPath) return { status: 'unavailable' };
  try {
    await bridge.revealUncPath(path);
    return { status: 'done' };
  } catch (error) {
    return { status: 'error', code: errorCodeFrom(error) };
  }
}

/**
 * Реестр загрузок оболочки (#1038): список последних завершённых загрузок
 * (новые первыми) — оболочка помнит его между запусками. `null` — браузер,
 * старая оболочка без команды или кривой payload мимо контракта.
 */
export async function desktopDownloadsList(): Promise<DownloadEntry[] | null> {
  const bridge = getDesktopBridge();
  if (!bridge || typeof bridge.downloadsList !== 'function') return null;
  try {
    const parsed = downloadEntrySchema.array().safeParse(await bridge.downloadsList());
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Признак нового протокола реестра загрузок (W15-09): команды `downloadOpen` /
 * `downloadReveal` принимают UUID `id`, а не абсолютный путь ОС. Установленные
 * старые оболочки без `clearSessionUi` ожидают `entry.path` — веб мягко сохраняет
 * совместимость до принудительного обновления оболочки.
 */
export function usesDownloadIdProtocol(): boolean {
  return typeof getDesktopBridge()?.clearSessionUi === 'function';
}

/**
 * «Показать в папке» для записи реестра (#1038, W15-09): новая оболочка получает
 * идентификатор записи `id`, старая — путь (внутри Rust гвард каталога «Загрузки»).
 */
export async function desktopDownloadReveal(target: string): Promise<boolean> {
  const bridge = getDesktopBridge();
  if (!bridge || typeof bridge.downloadReveal !== 'function') return false;
  try {
    await bridge.downloadReveal(target);
    return true;
  } catch {
    return false;
  }
}

/**
 * Открыть скачанный файл системным приложением (#1358, W15-07, W15-09): новая
 * оболочка резолвит путь по `id`, проверяет каталог «Загрузки» и строгий allowlist
 * безопасных форматов (остальное — `reveal_only`).
 */
export async function desktopDownloadOpen(target: string): Promise<DesktopDownloadOpenResult> {
  const bridge = getDesktopBridge();
  if (!bridge || typeof bridge.downloadOpen !== 'function') return { status: 'unavailable' };
  try {
    await bridge.downloadOpen(target);
    return { status: 'done' };
  } catch (error) {
    if (errorCodeFrom(error) === 'reveal_only') return { status: 'reveal_only' };
    return { status: 'error' };
  }
}

/**
 * Очистить историю реестра загрузок (#1358): очищает `downloads.json` в
 * оболочке, файлы на диске не трогает.
 */
export async function desktopDownloadsClear(): Promise<boolean> {
  const bridge = getDesktopBridge();
  if (!bridge || typeof bridge.downloadsClear !== 'function') return false;
  try {
    await bridge.downloadsClear();
    return true;
  } catch {
    return false;
  }
}

/** Подписчики живого события `download-finished` (#1038). */
const downloadsListeners = new Set<(entry: DownloadEntry) => void>();

export function registerDownloadsListener(fn: (entry: DownloadEntry) => void): () => void {
  downloadsListeners.add(fn);
  return () => {
    downloadsListeners.delete(fn);
  };
}

/** Валидная запись `download-finished` — всем подписчикам реестра. */
export function notifyDownloadFinished(entry: DownloadEntry): void {
  downloadsListeners.forEach((fn) => fn(entry));
}

/** Подписчики живого события `download-started` (#1358). */
const downloadStartedListeners = new Set<(event: DownloadStartedEvent) => void>();

export function registerDownloadStartedListener(
  fn: (event: DownloadStartedEvent) => void,
): () => void {
  downloadStartedListeners.add(fn);
  return () => {
    downloadStartedListeners.delete(fn);
  };
}

/** Валидное событие старта загрузки — всем подписчикам. */
export function notifyDownloadStarted(event: DownloadStartedEvent): void {
  downloadStartedListeners.forEach((fn) => fn(event));
}

/** Подписчики живого события `download-progress` (#1358). */
const downloadProgressListeners = new Set<(event: DownloadProgressEvent) => void>();

export function registerDownloadProgressListener(
  fn: (event: DownloadProgressEvent) => void,
): () => void {
  downloadProgressListeners.add(fn);
  return () => {
    downloadProgressListeners.delete(fn);
  };
}

/** Валидное событие прогресса загрузки — всем подписчикам. */
export function notifyDownloadProgress(event: DownloadProgressEvent): void {
  downloadProgressListeners.forEach((fn) => fn(event));
}
