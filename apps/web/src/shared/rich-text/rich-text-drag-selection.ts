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

interface DomSelectionSnapshot {
  anchorNode: Node;
  anchorOffset: number;
  focusNode: Node;
  focusOffset: number;
}

interface SavedDragSelection extends DomSelectionSnapshot {
  doc: EditorView['state']['doc'];
  /** Позиции ProseMirror (с сохранением направления anchor → head). */
  anchor: number;
  head: number;
}

function isInsideEditor(view: EditorView, node: Node | null): node is Node {
  return node !== null && view.dom.contains(node);
}

function readDomSelection(view: EditorView): DomSelectionSnapshot | null {
  const selection = typeof window === 'undefined' ? null : window.getSelection();
  if (!selection || selection.isCollapsed) return null;
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  if (!isInsideEditor(view, anchorNode) || !isInsideEditor(view, focusNode)) return null;
  return { anchorNode, anchorOffset, focusNode, focusOffset };
}

function sameDomSelection(a: DomSelectionSnapshot | null, b: DomSelectionSnapshot | null): boolean {
  return (
    a !== null &&
    b !== null &&
    a.anchorNode === b.anchorNode &&
    a.anchorOffset === b.anchorOffset &&
    a.focusNode === b.focusNode &&
    a.focusOffset === b.focusOffset
  );
}

function readSavedSelection(view: EditorView): SavedDragSelection | null {
  const snapshot = readDomSelection(view);
  if (!snapshot) return null;
  try {
    const anchor = view.posAtDOM(snapshot.anchorNode, snapshot.anchorOffset);
    const head = view.posAtDOM(snapshot.focusNode, snapshot.focusOffset);
    if (anchor === head) return null;
    return { ...snapshot, doc: view.state.doc, anchor, head };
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
  /** Выделение и точка нажатия на старте жеста — отличает клик по выделению от протяжки. */
  let gestureStart: { selection: DomSelectionSnapshot | null; x: number; y: number } | null = null;

  return new Plugin({
    key: KEEP_DRAG_SELECTION_KEY,
    props: {
      handleDOMEvents: {
        mousedown: (view, event) => {
          saved = null;
          gestureStart = {
            selection: readDomSelection(view),
            x: event.clientX,
            y: event.clientY,
          };
          return false;
        },
        mouseup: (view, event) => {
          const current = readSavedSelection(view);
          const start = gestureStart;
          gestureStart = null;
          if (current && start) {
            const sameSelection = sameDomSelection(current, start.selection);
            const moved = Math.hypot(event.clientX - start.x, event.clientY - start.y) > 3;
            // Обычный клик внутри уже выделенного фрагмента: выделение на mouseup
            // осталось прежним и указатель не двигался — не запоминаем, PM схлопнет его штатно.
            saved = sameSelection && !moved ? null : current;
          } else {
            saved = current;
          }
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
