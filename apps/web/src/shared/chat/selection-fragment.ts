/**
 * Фрагмент цитаты — ТОЛЬКО текст сообщения (#1021, решение владельца
 * 24.11.2026): выделение мышью легко заезжает на имя автора, мету времени
 * («изменено», чипы галочек), чипы файлов (название/размер) — раньше всё это
 * попадало в частичную цитату («Ответить с цитатой», баббл над выделением).
 * Выделение срезается до содержимого хоста текста сообщения
 * (`[data-slot="message-text"]`, тот же слот у `MessageText` в пузырях и
 * карточках постов) внутри контейнера `data-chat-message`.
 * Хоста нет (чисто медийное сообщение) — фрагмент пуст: цитировать нечего,
 * кроме текста. Сверху функции-потребители по-прежнему сами проверяют,
 * что выделение целиком внутри СВОЕГО контейнера.
 */

import {
  extractPlainFromFragment,
  sanitizeClipboardHtml,
  wrapWithInlineAncestors,
} from './message-clipboard.js';

/** Селектор хоста основного текста сообщения внутри контейнера. */
const TEXT_HOST_SELECTOR = '[data-slot="message-text"]';

/** Результат захвата выделения внутри контейнера сообщения. */
export interface CapturedMessageSelection {
  /** Фрагмент строго из текста сообщения для «Цитировать фрагмент» (#1021). */
  quote: string | null;
  /** Текст для «Копировать»: чистый срез текста сообщения, а при выделении
   *  вне основного текста (цитата, имя файла, мета) — сам выделенный текст (#1697). */
  copy: string | null;
  /** Безопасный HTML выделенного фрагмента для сохранения форматирования при вставке (#1699). */
  copyHtml: string | null;
}

/** Пустой результат захвата выделения (используется для сброса состояния). */
export const EMPTY_CAPTURED_SELECTION: CapturedMessageSelection = {
  quote: null,
  copy: null,
  copyHtml: null,
};

/** Пересечение выделения с границами элемента (null — пересечения нет).
 *  Позиция концов — через `compareDocumentPosition`/`contains`: у jsdom
 *  `Range.compareBoundaryPoints` реализован с другой семантикой, а тесты
 *  гоняются именно в jsdom. */
function clipRangeToHost(range: Range, host: Element): Range | null {
  const startInside = host.contains(range.startContainer);
  const endInside = host.contains(range.endContainer);
  const startsBefore =
    !startInside &&
    Boolean(host.compareDocumentPosition(range.startContainer) & Node.DOCUMENT_POSITION_PRECEDING);
  const endsAfter =
    !endInside &&
    Boolean(host.compareDocumentPosition(range.endContainer) & Node.DOCUMENT_POSITION_FOLLOWING);

  if (!startInside && !endInside) {
    // Оба конца вне хоста: выделение либо накрывает хост целиком (цитата =
    // весь текст сообщения), либо не пересекается с ним вовсе.
    if (!(startsBefore && endsAfter)) return null;
    const hostRange = document.createRange();
    hostRange.selectNodeContents(host);
    return hostRange;
  }
  const clipped = document.createRange();
  if (startInside) clipped.setStart(range.startContainer, range.startOffset);
  else clipped.setStart(host, 0);
  if (endInside) clipped.setEnd(range.endContainer, range.endOffset);
  else clipped.setEnd(host, host.childNodes.length);
  return clipped.collapsed ? null : clipped;
}

/** Извлекает текст (и безопасный HTML при `withHtml = true`) пересечения выделения
 *  с хостом основного текста сообщения. Когда оба конца внутри хоста, берём
 *  `selection.toString()`; при обрезке до хоста — `extractPlainFromFragment`,
 *  чтобы не терять переносы строк между абзацами и списками. */
function readHostFragment(
  selection: Selection,
  host: Element,
  withHtml = true,
): { text: string; html: string | null } | null {
  const range = selection.getRangeAt(0);
  const bothInside = host.contains(range.startContainer) && host.contains(range.endContainer);
  const targetRange = bothInside ? range : clipRangeToHost(range, host);
  if (!targetRange) return null;
  const cloned = bothInside && !withHtml ? null : targetRange.cloneContents();
  const text = (bothInside ? selection.toString() : extractPlainFromFragment(cloned!)).trim();
  if (text.length === 0) return null;
  if (!withHtml) return { text, html: null };
  const wrapped = wrapWithInlineAncestors(cloned!, targetRange.commonAncestorContainer, host);
  const html = sanitizeClipboardHtml(wrapped);
  return { text, html };
}

/** Текст выделения, ограниченный текстом сообщения; null — текста в
 *  выделении нет (или выделение пустое). */
export function selectionFragmentIn(container: Element): string | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const host = container.querySelector(TEXT_HOST_SELECTOR);
  if (!host) return null;
  return readHostFragment(selection, host, false)?.text ?? null;
}

/** Захват выделения внутри контейнера сообщения для цитирования и копирования.
 *  Оба конца выделения обязаны находиться внутри `container`; выделение в другом
 *  сообщении игнорируется. */
export function captureMessageSelection(container: Element): CapturedMessageSelection {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return EMPTY_CAPTURED_SELECTION;
  }
  const { anchorNode: anchor, focusNode: focus } = selection;
  if (!anchor || !focus || !container.contains(anchor) || !container.contains(focus)) {
    return EMPTY_CAPTURED_SELECTION;
  }
  const host = container.querySelector(TEXT_HOST_SELECTOR);
  const hostFragment = host ? readHostFragment(selection, host) : null;
  if (hostFragment) {
    return { quote: hostFragment.text, copy: hostFragment.text, copyHtml: hostFragment.html };
  }
  // Выделение целиком во вложенном блоке вне основного текста (цитата, имя файла,
  // мета): цитату не порождаем (#1021), но «Копировать» кладёт выделенный текст (#1697).
  const raw = selection.toString().trim();
  return { quote: null, copy: raw.length > 0 ? raw : null, copyHtml: null };
}
