import {
  downloadEntrySchema,
  type DownloadEntry,
  type DownloadProgressEvent,
  type DownloadStartedEvent,
} from '@nodus/contracts';

import { getDesktopBridge } from './desktop-bridge-global.js';

/**
 * Файлы и пути через мост: UNC-команды файлового сервера (#558) и реестр
 * загрузок оболочки (#1038, #1358). Секция вынесена из desktop-bridge (лимит
 * строк, I5); фан-аут живых событий старта/прогресса/финиша — здесь, мост
 * дёргает их из `bindDesktopShellEvents`.
 */

/**
 * Итог команды пути (#558): `done` — оболочка открыла/показала; `unavailable`
 * — браузер или старая оболочка без команды (веб оставляет «Скопировать
 * путь»); `error` — стабильный код отказа Rust (`not_found`,
 * `server_not_allowed`, `reveal_only`, …) для понятного сообщения.
 */
export type DesktopUncPathResult =
  { status: 'done' } | { status: 'unavailable' } | { status: 'error'; code: string };

/**
 * Итог открытия скачанного файла (#1358): `done` — системное приложение
 * открыло файл; `reveal_only` — расширение в списке запрещённых к запуску;
 * `error` — файл удалён/перемещён/не открылся; `unavailable` — браузер или
 * старая оболочка без команды `downloadOpen`.
 */
export type DesktopDownloadOpenResult =
  { status: 'done' } | { status: 'reveal_only' } | { status: 'error' } | { status: 'unavailable' };

/** Есть ли в установленной оболочке команды пути (старая — нет). */
export function desktopPathCommandsAvailable(): boolean {
  const bridge = getDesktopBridge();
  return (
    bridge !== null &&
    typeof bridge.openUncPath === 'function' &&
    typeof bridge.revealUncPath === 'function'
  );
}

function errorCodeFrom(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  return 'unknown';
}

/**
 * Открыть файл с сетевого сервера системным приложением (#558). Список
 * разрешённых папок приходит из «Настроек портала»; Rust независимо
 * проверяет путь и принадлежность списку — мост не доверяет веб-контенту.
 */
export async function desktopOpenUncPath(
  path: string,
  servers: readonly string[],
): Promise<DesktopUncPathResult> {
  const bridge = getDesktopBridge();
  if (!bridge || typeof bridge.openUncPath !== 'function') return { status: 'unavailable' };
  try {
    await bridge.openUncPath(path, [...servers]);
    return { status: 'done' };
  } catch (error) {
    return { status: 'error', code: errorCodeFrom(error) };
  }
}

/** Показать файл в проводнике с выделением (#558). */
export async function desktopRevealUncPath(
  path: string,
  servers: readonly string[],
): Promise<DesktopUncPathResult> {
  const bridge = getDesktopBridge();
  if (!bridge || typeof bridge.revealUncPath !== 'function') return { status: 'unavailable' };
  try {
    await bridge.revealUncPath(path, [...servers]);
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
 * «Показать в папке» для записи реестра (#1038): оболочка сама прогоняет
 * путь через гвард каталога «Загрузки». Ложь — браузер, старая оболочка или
 * отказ Rust (путь чужой/файл пропал).
 */
export async function desktopDownloadReveal(path: string): Promise<boolean> {
  const bridge = getDesktopBridge();
  if (!bridge || typeof bridge.downloadReveal !== 'function') return false;
  try {
    await bridge.downloadReveal(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Открыть скачанный файл системным приложением (#1358): Rust проверяет
 * каталог «Загрузки» и запрещает запуск исполняемых/скриптовых форматов
 * (`reveal_only`).
 */
export async function desktopDownloadOpen(path: string): Promise<DesktopDownloadOpenResult> {
  const bridge = getDesktopBridge();
  if (!bridge || typeof bridge.downloadOpen !== 'function') return { status: 'unavailable' };
  try {
    await bridge.downloadOpen(path);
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
