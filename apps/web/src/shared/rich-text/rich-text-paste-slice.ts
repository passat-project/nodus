/**
 * Безопасная вставка очищенного HTML в редакторы Tiptap/ProseMirror через нативный
 * `DOMParser.fromSchema(editor.schema).parseSlice(...)` (#2080).
 *
 * Исключает ловушку `@tiptap/core insertContentAt`: при передаче HTML-строки, которая
 * парсится в чистый текст без марок (`isOnlyTextContent === true`), Tiptap ошибочно
 * вызывает `tr.insertText(rawHtmlString)` и впечатывает сырые теги (`<span>...</span>`,
 * `<a>...</a>`, `&amp;`) буквальным текстом в документ.
 */
import type { Editor } from '@tiptap/react';
import { DOMParser as PMDOMParser, type Slice } from '@tiptap/pm/model';

/** Парсит очищенный HTML в нативный ProseMirror `Slice` по текущей схеме редактора. */
function parseSanitizedHtmlToSlice(editor: Editor, html: string): Slice {
  const wrapper = document.createElement('div');
  wrapper.innerHTML = html;
  return PMDOMParser.fromSchema(editor.schema).parseSlice(wrapper);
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
  const slice = parseSanitizedHtmlToSlice(editor, html);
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
 * Безопасно заменяет диапазон `[from, to]` распарсенным `Slice` одной транзакцией
 * (одно нажатие `Ctrl+Z` полностью откатывает действие).
 */
export function replaceRangeWithParsedHtml(
  editor: Editor,
  from: number,
  to: number,
  html: string,
): boolean {
  const slice = parseSanitizedHtmlToSlice(editor, html);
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
