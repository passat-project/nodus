import { ui } from '@nodus/contracts';

import { getAttention } from '../attention/attention-store.js';

/**
 * Политика приватности десктопных попапов (ADR-0064, W15-11, W15-12):
 * конфиденциальные письма/задачи, секретные проекты и сообщения при
 * заблокированной сессии ОС обезличиваются до показа — заголовок/текст
 * заменяются нейтральной заглушкой, аватар не передаётся, быстрый ответ
 * отключается (`canReply: false`).
 */

/** Нужно ли обезличить содержимое попапа перед отправкой в оболочку. */
export function shouldMaskDesktopPopup(masked?: boolean): boolean {
  return masked === true || getAttention().systemLocked;
}

/** Обезличенный заголовок попапа (с сохранением маркера «Важное» для срочных). */
export function redactedPopupTitle(urgent: boolean): string {
  return urgent ? `${ui.notifications.priorityUrgent}: Nodus` : 'Nodus';
}

/** Обезличенное превью попапа в стиле Web Push (ADR-0064). */
export function redactedPopupPreview(kind: 'letter' | 'generic'): string {
  return kind === 'letter' ? ui.mobile.push.redactedLetter : ui.mobile.push.redactedGeneric;
}
