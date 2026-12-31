/**
 * Безопасная вставка очищенного HTML в редакторы Tiptap/ProseMirror через инертный
 * `DOMParser.parseFromString` + нативный `PMDOMParser.fromSchema(editor.schema)` (#2080).
 *
 * 1. Инертный документ гарантирует, что браузер не инициирует сетевых запросов и не исполнит
 *    `onerror`/`onload`, даже если функция будет вызвана с несанитизированной HTML-строкой.
 * 2. Исключает ловушку `@tiptap/core insertContentAt`, который при `isOnlyTextContent === true`
 *    впечатывал сырые теги (`<span>...</span>`, `<a>...</a>`, `&amp;`) буквальным текстом.
 */
import type { Editor } from '@tiptap/react';
import { DOMParser as PMDOMParser, Slice } from '@tiptap/pm/model';

/** Парсит HTML в инертном документе в нативный ProseMirror `Slice` по схеме редактора. */
function parseHtmlToSlice(editor: Editor, html: string, closed = false): Slice {
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  const slice = PMDOMParser.fromSchema(editor.schema).parseSlice(parsed.body);
  // Закрытый срез (`openStart = 0, openEnd = 0`) нужен для блочной замены диапазона
  // (например, «Оставить списком» после текста в абзаце), чтобы первый `<li><p>` не
  // вливался в предыдущий абзац со сдвигом нумерации (#2080).
  return closed ? new Slice(slice.content, 0, 0) : slice;
}

/**
 * Безопасно вставляет очищенный HTML в текущее выделение редактора через
 * `PMDOMParser.parseSlice` + `tr.replaceSelection(slice)` и возвращает точный
 * диапазон `[from, to]` вставленного фрагмента для плашки переключения режима.
 */
export function insertParsedHtml(
  editor: Editor,
  html: string,
): { from: number; to: number } | null {
  const slice = parseHtmlToSlice(editor, html, false);
  if (slice.content.size === 0) return null;
  let range: { from: number; to: number } | null = null;
  const ok = editor
    .chain()
    .focus()
    .command(({ tr, dispatch }) => {
      const from = tr.selection.from;
      tr.replaceSelection(slice);
      const to = tr.selection.to;
      if (dispatch) dispatch(tr);
      if (to > from) range = { from, to };
      return true;
    })
    .run();
  return ok ? range : null;
}

/**
 * Безопасно заменяет диапазон `[from, to]` закрытым распарсенным `Slice` одной транзакцией
 * (одно нажатие `Ctrl+Z` полностью откатывает действие).
 */
export function replaceRangeWithParsedHtml(
  editor: Editor,
  from: number,
  to: number,
  html: string,
): boolean {
  const slice = parseHtmlToSlice(editor, html, true);
  if (slice.content.size === 0) return false;
  return editor
    .chain()
    .focus()
    .command(({ tr, dispatch }) => {
      tr.replaceRange(from, to, slice);
      if (dispatch) dispatch(tr);
      return true;
    })
    .run();
}
