import type { OfficeConfig } from '@nodus/contracts';

import { isDesktopShell } from '../desktop/desktop-bridge.js';
import { openOrFocusFileTab } from '../lib/tab-bridge.js';
import { resolveViewerRoute } from './viewer-registry.js';
import type { ViewerTarget } from './viewer-store.js';

/** Запасной потолок размера документа (50 МБ), пока `GET /files/office-config` ещё грузится. */
const DEFAULT_MAX_VIEW_BYTES = 52_428_800;

/**
 * Распознаёт популярные модификаторы открытия в новой вкладке (`Ctrl`/`Cmd`/`Shift` + клик)
 * по единому канону ссылок портала (`use-link-interception.ts`, #2012).
 */
export function newTabClickOptions(event: {
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey?: boolean;
}): { newTab: true } | undefined {
  if (event.altKey) return undefined;
  return event.ctrlKey || event.metaKey || event.shiftKey ? { newTab: true } : undefined;
}

/** Собирает внутренний URL страницы отдельного документа `/files/$fileId` (#2012). */
export function buildFilePageUrl(fileId: string, initialPage?: number): string {
  const base = `/files/${encodeURIComponent(fileId)}`;
  return initialPage && initialPage > 1 ? `${base}?page=${initialPage}` : base;
}

/**
 * Определяет, должен ли файл открываться в отдельной вкладке из мессенджера (#2012):
 * - PDF, офисные документы (Word, Excel, PowerPoint, таблицы в пределах лимита) и
 *   текстовые файлы → `true` (новая вкладка, чтобы не перекрывать переписку);
 * - фото, видео, аудио → `false` (быстрый лайтбокс / кинозал / плеер);
 * - архивы, DWG, неподдерживаемые и слишком большие файлы → `false` (карточка скачивания).
 */
export function isDocumentForNewTab(
  target: Pick<ViewerTarget, 'name' | 'mime' | 'size'>,
  officeConfig?: OfficeConfig | null,
): boolean {
  if (
    target.mime.startsWith('image/') ||
    target.mime.startsWith('video/') ||
    target.mime.startsWith('audio/')
  ) {
    return false;
  }
  const route = resolveViewerRoute(target.name, target.mime, target.size, {
    // Офисный документ остаётся документом отдельной вкладки даже при временной
    // недоступности движка ONLYOFFICE (страница покажет PDF-копию или карточку скачивания).
    officeEnabled: true,
    maxViewBytes: officeConfig?.maxViewBytes ?? DEFAULT_MAX_VIEW_BYTES,
  });
  return route.kind === 'office' || route.kind === 'pdf' || route.kind === 'text';
}

/**
 * Открывает документ на странице `/files/$fileId` в отдельной вкладке (#2012):
 * - в десктоп-оболочке — фокусирует уже открытую вкладку этого файла или создаёт новую
 *   (`background: true` открывает в фоне с именем файла, не уводя фокус с переписки);
 * - в браузере — открывает новую вкладку браузера (`noopener`); при блокировке попапа
 *   возвращает `false`, чтобы вызывающий откатился на встроенную модалку.
 */
export function openDocumentInNewTab(
  target: Pick<ViewerTarget, 'fileId' | 'name' | 'initialPage'>,
  options?: { background?: boolean },
): boolean {
  const url = buildFilePageUrl(target.fileId, target.initialPage);
  if (isDesktopShell()) {
    openOrFocusFileTab(url, {
      focus: !options?.background,
      title: target.name,
    });
    return true;
  }
  if (typeof window === 'undefined' || typeof window.open !== 'function') {
    return false;
  }
  // По спецификации WHATWG `window.open(url, '_blank', 'noopener')` всегда возвращает `null`
  // даже при успешном открытии вкладки, что ломало бы детект блокировки попапа и открывало
  // лишнюю модалку на вкладке чата. Открываем same-origin URL и сразу обнуляем `opener`.
  const opened = window.open(url, '_blank');
  if (!opened) return false;
  try {
    opened.opener = null;
  } catch {
    /* игнорируем ограничения окружения на запись opener */
  }
  return true;
}
