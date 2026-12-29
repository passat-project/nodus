import type { Editor, JSONContent } from '@tiptap/react';
import type { Node as PMNode } from '@tiptap/pm/model';
import { TextSelection } from '@tiptap/pm/state';

/** Тип списка, поддерживаемый умным переключением строк (`hardBreak` → отдельные пункты, #2005). */
export type SmartListKind = 'bulletList' | 'orderedList' | 'taskList';

/** Сегмент одной логической строки внутри абзаца с мягкими переносами (`hardBreak`). */
interface LineSegment {
  /** Позиция начала сегмента внутри документа (относительно `doc`). */
  start: number;
  /** Позиция конца сегмента внутри документа (до `hardBreak` или конца абзаца). */
  end: number;
  /** Inline-узлы строки с сохранением всех марок, ссылок и `@упоминаний`. */
  nodes: PMNode[];
}

/** Признак внешнего HTML-списка (`<ol>` / `<ul>`) без служебного маркера ProseMirror и без `<table>`. */
const HTML_LIST_TAG_RE = /<(?:ol|ul)[\s>]/iu;
const HTML_TABLE_TAG_RE = /<table[\s>]/iu;
const PROSEMIRROR_SLICE_RE = /data-pm-slice/iu;

/**
 * Определяет, что в буфере обмена пришёл внешний HTML-список (Word, Excel, браузер),
 * а не копирование из собственного редактора ProseMirror и не HTML-таблица (#2005).
 */
export function isExternalHtmlListPaste(html: string, plain: string): boolean {
  if (!html || !plain || !plain.trim()) return false;
  if (PROSEMIRROR_SLICE_RE.test(html) || HTML_TABLE_TAG_RE.test(html)) return false;
  return HTML_LIST_TAG_RE.test(html);
}

/**
 * Преобразует plain-text в набор обычных абзацев Tiptap (`\n\n` — новый абзац,
 * одиночный `\n` — `hardBreak`) без автопреобразования в списки (#2005).
 */
export function plainTextToParagraphNodes(plain: string): JSONContent[] {
  const normalized = plain.replace(/\r\n?/gu, '\n');
  const blocks = normalized.split(/\n{2,}/u);
  return blocks.map((block) => {
    const lines = block.split('\n');
    const content: JSONContent[] = [];
    lines.forEach((line, idx) => {
      if (idx > 0) content.push({ type: 'hardBreak' });
      if (line.length > 0) content.push({ type: 'text', text: line });
    });
    return content.length > 0 ? { type: 'paragraph', content } : { type: 'paragraph' };
  });
}

/**
 * Перехватывает `Ctrl+V` внешнего HTML-списка (`<ol>`/`<ul>` без `data-pm-slice`)
 * и вставляет `plain` как обычные строки без автопреобразования в список (#2005).
 */
export function tryHandleListPaste(
  editor: Editor | null | undefined,
  event: Pick<ClipboardEvent, 'preventDefault'>,
  plain: string,
  html: string,
): boolean {
  if (!editor || !isExternalHtmlListPaste(html, plain)) return false;
  event.preventDefault();
  editor.chain().focus().insertContent(plainTextToParagraphNodes(plain)).run();
  return true;
}

/** Разбивает содержимое абзаца на логические строки по узлам `hardBreak`. */
function splitParagraphByHardBreaks(paragraph: PMNode, paraPos: number): LineSegment[] {
  const segments: LineSegment[] = [];
  let currentNodes: PMNode[] = [];
  let segStart = paraPos + 1;
  let offset = paraPos + 1;

  paragraph.forEach((child) => {
    if (child.type.name === 'hardBreak') {
      segments.push({ start: segStart, end: offset, nodes: currentNodes });
      offset += child.nodeSize;
      segStart = offset;
      currentNodes = [];
    } else {
      currentNodes.push(child);
      offset += child.nodeSize;
    }
  });
  segments.push({ start: segStart, end: offset, nodes: currentNodes });
  return segments;
}

/** Склеивает несколько строковых сегментов обратно в один `paragraph` через `hardBreak`. */
function joinSegmentsIntoParagraph(
  schema: PMNode['type']['schema'],
  segments: readonly LineSegment[],
): PMNode {
  const hardBreak = schema.nodes.hardBreak;
  const content: PMNode[] = [];
  segments.forEach((seg, idx) => {
    if (idx > 0 && hardBreak) content.push(hardBreak.create());
    content.push(...seg.nodes);
  });
  return schema.nodes.paragraph!.create(null, content);
}

/** Вычисляет диапазон индексов строк абзаца, затронутых выделением `[selFrom, selTo]`. */
function resolveSelectedLineRange(
  segments: readonly LineSegment[],
  selFrom: number,
  selTo: number,
): [number, number] {
  if (selFrom === selTo) {
    const hit = segments.findIndex((seg) => selFrom >= seg.start && selFrom <= seg.end);
    const idx = hit === -1 ? segments.length - 1 : hit;
    return [idx, idx];
  }
  let first = -1;
  let last = -1;
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]!;
    const touches =
      seg.start === seg.end
        ? seg.start >= selFrom && seg.start <= selTo
        : seg.end > selFrom && seg.start < selTo;
    if (touches) {
      if (first === -1) first = i;
      last = i;
    }
  }
  if (first === -1) return [0, segments.length - 1];
  return [first, last];
}

/** Проверяет, содержит ли абзац хотя бы один `hardBreak`. */
function hasHardBreak(node: PMNode): boolean {
  let found = false;
  node.forEach((child) => {
    if (child.type.name === 'hardBreak') found = true;
  });
  return found;
}

/** Проверяет, находится ли позиция абзаца внутри списка или блока кода. */
function isInsideListOrCode(doc: PMNode, pos: number): boolean {
  const $pos = doc.resolve(pos);
  for (let d = $pos.depth; d > 0; d -= 1) {
    const name = $pos.node(d).type.name;
    if (name === 'listItem' || name === 'taskItem' || name === 'codeBlock') return true;
  }
  return false;
}

/**
 * Умное переключение списка (`orderedList` / `bulletList` / `taskList`, #2005):
 * в чате `Shift+Enter` / `Ctrl+Enter` вставляют `hardBreak` (`<br>`) внутри одного
 * абзаца, из-за чего штатный `toggleOrderedList` оборачивал все 10 выделенных строк
 * в единственный пункт `1.`. Перед включением списка разбиваем выделенные (или текущую
 * под курсором) строки с `hardBreak` на отдельные абзацы в той же транзакции, чтобы:
 * - каждая выделенная строка стала отдельным пунктом (`1.`, `2.`, …);
 * - строки вне выделения остались обычным текстом;
 * - одно нажатие `Ctrl+Z` откатывало всё действие целиком.
 */
export function toggleSmartList(editor: Editor | null | undefined, kind: SmartListKind): boolean {
  if (!editor) return false;

  const runNativeToggle = (chain: ReturnType<Editor['chain']>) => {
    if (kind === 'bulletList') return chain.toggleBulletList();
    if (kind === 'orderedList') return chain.toggleOrderedList();
    return chain.toggleTaskList();
  };

  // Выключение текущего списка или переключение между типами уже существующего списка — штатно.
  if (
    editor.isActive(kind) ||
    editor.isActive('bulletList') ||
    editor.isActive('orderedList') ||
    editor.isActive('taskList')
  ) {
    return runNativeToggle(editor.chain().focus()).run();
  }

  return runNativeToggle(
    editor
      .chain()
      .focus()
      .command(({ tr, state }) => {
        const { from: selFrom, to: selTo } = state.selection;
        const targets: { pos: number; node: PMNode }[] = [];

        state.doc.nodesBetween(selFrom, selTo, (node, pos) => {
          if (node.type.name === 'paragraph') {
            if (hasHardBreak(node) && !isInsideListOrCode(state.doc, pos)) {
              targets.push({ pos, node });
            }
            return false;
          }
          return true;
        });

        if (targets.length === 0) return true;

        const schema = state.schema;
        const paragraphType = schema.nodes.paragraph;
        if (!paragraphType) return true;

        // Границы итогового выделения отслеживаем через маппинг транзакции.
        let nextFrom = selFrom;
        let nextTo = selTo;
        let customFrom: number | null = null;
        let customTo: number | null = null;

        // Итерируем от конца к началу, чтобы позиции более ранних узлов не смещались.
        for (let t = targets.length - 1; t >= 0; t -= 1) {
          const { pos, node } = targets[t]!;
          const segments = splitParagraphByHardBreaks(node, pos);
          const [firstIdx, lastIdx] = resolveSelectedLineRange(segments, selFrom, selTo);
          const beforeSegs = segments.slice(0, firstIdx);
          const selectedSegs = segments.slice(firstIdx, lastIdx + 1);
          const afterSegs = segments.slice(lastIdx + 1);

          const nonEmptySelected = selectedSegs.filter((seg) => seg.nodes.length > 0);
          const itemSegs =
            nonEmptySelected.length > 0 ? nonEmptySelected : [selectedSegs[0] ?? segments[0]!];

          const replacement: PMNode[] = [];
          let beforeSize = 0;
          if (beforeSegs.length > 0) {
            const beforeNode = joinSegmentsIntoParagraph(schema, beforeSegs);
            replacement.push(beforeNode);
            beforeSize = beforeNode.nodeSize;
          }

          let selectedBlockSize = 0;
          for (const seg of itemSegs) {
            const p = paragraphType.create(null, seg.nodes);
            replacement.push(p);
            selectedBlockSize += p.nodeSize;
          }

          if (afterSegs.length > 0) {
            replacement.push(joinSegmentsIntoParagraph(schema, afterSegs));
          }

          tr.replaceWith(pos, pos + node.nodeSize, replacement);
          const blockStart = pos + beforeSize + 1;
          const blockEnd = pos + beforeSize + selectedBlockSize - 1;

          // Сдвигаем ранее вычисленный правый край (`customTo`) на дельту текущей замены.
          const delta = replacement.reduce((sum, item) => sum + item.nodeSize, 0) - node.nodeSize;
          if (customTo !== null) {
            customTo += delta;
          } else {
            customTo = blockEnd;
          }
          customFrom = blockStart;
        }

        // Если начало или конец выделения лежали в обычном абзаце без `hardBreak`, сохраняем их.
        const firstTarget = targets[0]!;
        const lastTarget = targets[targets.length - 1]!;
        if (selFrom < firstTarget.pos) {
          nextFrom = selFrom;
        } else if (customFrom !== null) {
          nextFrom = customFrom;
        }
        if (selTo > lastTarget.pos + lastTarget.node.nodeSize) {
          nextTo = tr.mapping.map(selTo);
        } else if (customTo !== null) {
          nextTo = customTo;
        }

        const safeFrom = Math.max(0, Math.min(nextFrom, tr.doc.content.size));
        const safeTo = Math.max(safeFrom, Math.min(nextTo, tr.doc.content.size));
        // `TextSelection.between` выравнивает границы (в т.ч. после `AllSelection` / `Ctrl+A`
        // рядом с `blockquote` или другим списком) на ближайшие текстовые узлы без warning.
        tr.setSelection(TextSelection.between(tr.doc.resolve(safeFrom), tr.doc.resolve(safeTo)));
        return true;
      }),
  ).run();
}
