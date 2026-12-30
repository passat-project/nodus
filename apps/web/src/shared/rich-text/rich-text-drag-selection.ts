import { Extension } from '@tiptap/react';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';

/**
 * Сохранение короткого выделения мышью (#2037).
 *
 * Chromium/WebView2 трактует короткую протяжку (ниже порога «клик или драг»,
 * около 10 CSS px) как обычный клик и между `mouseup` и `click` схлопывает
 * выделение в каретку. Плагин запоминает непустое выделение на `mouseup` и в
 * завершающем `click` восстанавливает его (DOM-выделение с направлением +
 * состояние ProseMirror), если браузер уже схлопнул его. Сбрасывается на
 * новом `mousedown` — обычный клик без протяжки по-прежнему ставит каретку.
 */
const KEEP_DRAG_SELECTION_KEY = new PluginKey('nodusKeepDragSelection');

interface SavedDragSelection {
  doc: EditorView['state']['doc'];
  anchorNode: Node;
  anchorOffset: number;
  focusNode: Node;
  focusOffset: number;
  /** Позиции ProseMirror (с сохранением направления anchor → head). */
  anchor: number;
  head: number;
}

function isInsideEditor(view: EditorView, node: Node | null): node is Node {
  return node !== null && view.dom.contains(node);
}

function readSavedSelection(view: EditorView): SavedDragSelection | null {
  const selection = typeof window === 'undefined' ? null : window.getSelection();
  if (!selection || selection.isCollapsed) return null;
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  if (!isInsideEditor(view, anchorNode) || !isInsideEditor(view, focusNode)) return null;
  try {
    const anchor = view.posAtDOM(anchorNode, anchorOffset);
    const head = view.posAtDOM(focusNode, focusOffset);
    if (anchor === head) return null;
    return {
      doc: view.state.doc,
      anchorNode,
      anchorOffset,
      focusNode,
      focusOffset,
      anchor,
      head,
    };
  } catch {
    // Узел вне текстовой модели (например, между блоками) — не восстанавливаем.
    return null;
  }
}

function restoreCollapsedSelection(view: EditorView, saved: SavedDragSelection): boolean {
  if (saved.doc !== view.state.doc) return false;
  if (!isInsideEditor(view, saved.anchorNode) || !isInsideEditor(view, saved.focusNode))
    return false;
  const selection = typeof window === 'undefined' ? null : window.getSelection();
  if (!selection || !selection.isCollapsed) return false;
  try {
    selection.setBaseAndExtent(
      saved.anchorNode,
      saved.anchorOffset,
      saved.focusNode,
      saved.focusOffset,
    );
  } catch {
    return false;
  }
  try {
    const restored = TextSelection.create(view.state.doc, saved.anchor, saved.head);
    if (!view.state.selection.eq(restored)) {
      view.dispatch(view.state.tr.setSelection(restored));
    }
  } catch {
    // DOM-выделение уже восстановлено — ProseMirror подхватит его по selectionchange.
  }
  return true;
}

/** Плагин без привязки к DOM-событиям Tiptap — для тестов и `addProseMirrorPlugins`. */
export function createKeepDragSelectionPlugin(): Plugin {
  let saved: SavedDragSelection | null = null;

  return new Plugin({
    key: KEEP_DRAG_SELECTION_KEY,
    props: {
      handleDOMEvents: {
        mousedown: () => {
          saved = null;
          return false;
        },
        mouseup: (view) => {
          saved = readSavedSelection(view);
          return false;
        },
        click: (view) => {
          const pending = saved;
          saved = null;
          if (pending) restoreCollapsedSelection(view, pending);
          return false;
        },
      },
    },
  });
}

export const NodusKeepDragSelection = Extension.create({
  name: 'nodusKeepDragSelection',

  addProseMirrorPlugins() {
    return [createKeepDragSelectionPlugin()];
  },
});
