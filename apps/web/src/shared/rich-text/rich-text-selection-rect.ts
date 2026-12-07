import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import type { Editor } from '@tiptap/react';

/** Геометрический прямоугольник выделенного текста в координатах окна. */
export interface SelectionBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/**
 * Сужает диапазон выделения `[from, to]` до фактических границ первого и последнего
 * inline-узла (текста или атомарного чипа `@упоминания`) внутри документа (#1310).
 *
 * При `AllSelection` (`Ctrl+A`) ProseMirror задаёт `from = 0`, `to = doc.content.size`
 * снаружи блочного `<p>`, из-за чего `coordsAtPos` возвращал ширину всего композера
 * вместо ширины набранных букв.
 */
export function resolveSelectionTextBounds(
  doc: ProseMirrorNode,
  from: number,
  to: number,
): { from: number; to: number } {
  let firstPos: number | null = null;
  let lastPos: number | null = null;

  doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isText && !(node.isInline && node.isLeaf)) return true;
    const start = Math.max(from, pos);
    const end = Math.min(to, pos + node.nodeSize);
    if (start >= end) return false;
    if (firstPos === null || start < firstPos) firstPos = start;
    if (lastPos === null || end > lastPos) lastPos = end;
    return false;
  });

  if (firstPos !== null && lastPos !== null && firstPos < lastPos) {
    return { from: firstPos, to: lastPos };
  }
  return { from, to };
}

/**
 * Вычисляет ограничивающий прямоугольник выделенного текста в редакторе Tiptap (#1310):
 * - для однострочного выделения использует точные границы текста `coordsAtPos(from, 1)` /
 *   `coordsAtPos(to, -1)`;
 * - для многострочного выделения объединяет `Range.getClientRects()` по текстовым узлам
 *   (с откатом на `coordsAtPos` для jsdom).
 */
export function measureSelectionBox(editor: Editor): SelectionBox | null {
  const { selection, doc } = editor.state;
  if (selection.empty) return null;

  const { from, to } = resolveSelectionTextBounds(doc, selection.from, selection.to);
  const start = editor.view.coordsAtPos(from, 1);
  const end = editor.view.coordsAtPos(to, -1);

  if (Math.abs(start.top - end.top) > 4 && typeof document !== 'undefined') {
    try {
      const startDom = editor.view.domAtPos(from);
      const endDom = editor.view.domAtPos(to);
      const range = document.createRange();
      range.setStart(startDom.node, startDom.offset);
      range.setEnd(endDom.node, endDom.offset);
      const rects = Array.from(range.getClientRects()).filter(
        (rect) => rect.width > 0 && rect.height > 0,
      );
      if (rects.length > 0) {
        return {
          left: Math.min(...rects.map((r) => r.left)),
          right: Math.max(...rects.map((r) => r.right)),
          top: Math.min(...rects.map((r) => r.top)),
          bottom: Math.max(...rects.map((r) => r.bottom)),
        };
      }
    } catch {
      // В jsdom или на нестандартных границах DOM используем координаты ProseMirror ниже.
    }
  }

  return {
    left: Math.min(start.left, end.left),
    right: Math.max(start.right, end.right),
    top: Math.min(start.top, end.top),
    bottom: Math.max(start.bottom, end.bottom),
  };
}
