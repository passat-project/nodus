/**
 * Применение действий плашки вставки (`applyPasteOfferAction`) и нормализация JSON-дерева
 * `marked` под схему ProseMirror текущего редактора (#2042).
 * Загружается лениво только при появлении `RichTextPasteBar`, не раздувая стартовый чанк web.
 */
import type { Editor, JSONContent } from '@tiptap/react';
import type { Node as PMNode, Schema } from '@tiptap/pm/model';

import { isSafeClipboardHref } from './rich-text-clipboard.js';
import { plainTextToParagraphNodes } from './rich-text-list-commands.js';
import { cleanClipboardPlainText } from './rich-text-paste-normalize.js';
import { replaceRangeWithParsedHtml } from './rich-text-paste-slice.js';
import type { PasteOffer, PasteOfferAction } from './rich-text-paste.js';

/** Верхние границы безопасности при парсинге сырого Markdown и обходе JSON-дерева. */
const MAX_MARKDOWN_PASTE_CHARS = 32_000;
const DEEP_QUOTE_RE = /^(?:[ \t]*>){13,}/mu;
const MAX_JSON_DEPTH = 32;

/** Добавляет марку `bold` к инлайн-узлам (для превращения `### Заголовок` в жирный абзац в чате). */
function applyBoldToInline(nodes: JSONContent[] | undefined, schema: Schema): JSONContent[] {
  if (!Array.isArray(nodes)) return [];
  const hasBold = Boolean(schema.marks.bold);
  return nodes.map((child) => {
    if (!hasBold || child.type !== 'text') return child;
    const marks = Array.isArray(child.marks) ? [...child.marks] : [];
    if (!marks.some((m) => m.type === 'bold')) marks.push({ type: 'bold' });
    return { ...child, marks };
  });
}

/** Оборачивает голые инлайн-узлы на верхнем уровне контейнера в `paragraph` (защита схемы ProseMirror). */
export function wrapTopLevelInlineNodes(
  nodes: readonly JSONContent[],
  schema: Schema,
): JSONContent[] {
  const out: JSONContent[] = [];
  let inlineBuf: JSONContent[] = [];
  const flush = () => {
    if (inlineBuf.length === 0) return;
    out.push({ type: 'paragraph', content: inlineBuf });
    inlineBuf = [];
  };
  for (const node of nodes) {
    const spec = typeof node.type === 'string' ? schema.nodes[node.type] : undefined;
    if (node.type === 'text' || spec?.isInline) {
      inlineBuf.push(node);
    } else {
      flush();
      out.push(node);
    }
  }
  flush();
  return out;
}

/** Приводит дерево `JSONContent` от `editor.markdown.parse` к текущей схеме ProseMirror:
 *  в профиле `chat` отсутствуют `heading`, `horizontalRule`, `taskList` и `image` — передача
 *  неизвестного типа в `insertContentAt` ломала транзакцию и стирала выделенный диапазон (#2042). */
export function sanitizeJsonNodesForSchema(
  nodes: readonly JSONContent[] | undefined,
  schema: Schema,
  depth = 0,
): JSONContent[] {
  if (!Array.isArray(nodes) || depth > MAX_JSON_DEPTH) return [];
  const out: JSONContent[] = [];

  for (const node of nodes) {
    if (!node || typeof node !== 'object' || typeof node.type !== 'string') continue;

    if (node.type === 'text') {
      if (typeof node.text !== 'string' || node.text.length === 0) continue;
      const rawMarks = Array.isArray(node.marks)
        ? (node.marks as Array<{ type?: string; attrs?: Record<string, unknown> }>)
        : undefined;
      const safeMarks = rawMarks
        ? rawMarks.filter((m) => {
            if (!m || typeof m.type !== 'string' || !schema.marks[m.type]) return false;
            if (m.type === 'link') {
              const href = typeof m.attrs?.href === 'string' ? m.attrs.href : '';
              return isSafeClipboardHref(href);
            }
            return true;
          })
        : undefined;
      out.push(
        safeMarks && safeMarks.length > 0
          ? {
              type: 'text',
              text: node.text,
              marks: safeMarks as NonNullable<JSONContent['marks']>,
            }
          : { type: 'text', text: node.text },
      );
      continue;
    }

    if (node.type === 'heading' && !schema.nodes.heading) {
      const inner = sanitizeJsonNodesForSchema(node.content, schema, depth + 1);
      if (inner.length > 0) {
        out.push({ type: 'paragraph', content: applyBoldToInline(inner, schema) });
      }
      continue;
    }

    if (node.type === 'taskList' && !schema.nodes.taskList && schema.nodes.bulletList) {
      const items = sanitizeJsonNodesForSchema(node.content, schema, depth + 1);
      if (items.length > 0) out.push({ type: 'bulletList', content: items });
      continue;
    }
    if (node.type === 'taskItem' && !schema.nodes.taskItem && schema.nodes.listItem) {
      const content = sanitizeJsonNodesForSchema(node.content, schema, depth + 1);
      if (content.length > 0) out.push({ type: 'listItem', content });
      continue;
    }

    if (!schema.nodes[node.type]) {
      if (Array.isArray(node.content)) {
        out.push(...sanitizeJsonNodesForSchema(node.content, schema, depth + 1));
      }
      continue;
    }

    let safeChildren = Array.isArray(node.content)
      ? sanitizeJsonNodesForSchema(node.content, schema, depth + 1)
      : undefined;

    if ((node.type === 'listItem' || node.type === 'blockquote') && safeChildren) {
      safeChildren = wrapTopLevelInlineNodes(safeChildren, schema).filter(
        (child, idx, arr) =>
          !(
            child.type === 'paragraph' &&
            (!child.content || child.content.length === 0) &&
            arr.length > 1 &&
            idx === 0
          ),
      );
      if (node.type === 'listItem' && safeChildren[0]?.type !== 'paragraph') {
        safeChildren = [{ type: 'paragraph' }, ...safeChildren];
      }
    }

    if (
      (node.type === 'bulletList' ||
        node.type === 'orderedList' ||
        node.type === 'listItem' ||
        node.type === 'blockquote' ||
        node.type === 'table') &&
      (!safeChildren || safeChildren.length === 0)
    ) {
      continue;
    }

    out.push({
      ...node,
      ...(safeChildren !== undefined ? { content: safeChildren } : {}),
    });
  }

  return out;
}

/** Заменяет диапазон `[from, to]` на чистый текст без наследования марок и без разрыва абзаца
 *  для одноабзацных вставок (одна транзакция → один `Ctrl+Z`, #2042). */
function replaceRangeWithPlain(editor: Editor, from: number, to: number, plain: string): boolean {
  const paragraphs = plainTextToParagraphNodes(plain);
  if (paragraphs.length === 1) {
    return editor
      .chain()
      .focus()
      .command(({ tr, state }) => {
        const schema = state.schema;
        const lines = plain.replace(/\r\n?/gu, '\n').split('\n');
        const nodes: PMNode[] = [];
        lines.forEach((line, idx) => {
          if (idx > 0 && schema.nodes.hardBreak) nodes.push(schema.nodes.hardBreak.create());
          if (line.length > 0) nodes.push(schema.text(line));
        });
        tr.replaceWith(from, to, nodes);
        return true;
      })
      .run();
  }
  return editor.chain().focus().insertContentAt({ from, to }, paragraphs).run();
}

/** Применяет выбранное на плашке действие к ранее вставленному диапазону одной транзакцией
 *  (одно нажатие `Ctrl+Z` полностью откатывает переключение). */
export function applyPasteOfferAction(
  editor: Editor | null | undefined,
  offer: PasteOffer,
  action: PasteOfferAction,
): boolean {
  if (!editor || editor.isDestroyed) return false;
  const maxPos = editor.state.doc.content.size;
  const from = Math.max(0, Math.min(offer.from, maxPos));
  const to = Math.max(from, Math.min(offer.to, maxPos));
  if (to <= from) return false;

  if (action === 'plain') {
    const cleanPlain = cleanClipboardPlainText(offer.plain);
    if (!cleanPlain) return false;
    return replaceRangeWithPlain(editor, from, to, cleanPlain);
  }

  if (action === 'keep-list' && offer.originalListHtml) {
    return replaceRangeWithParsedHtml(editor, from, to, offer.originalListHtml);
  }

  if (action === 'apply-markdown') {
    const mdParser = (
      editor as unknown as { markdown?: { parse: (s: string) => { content?: JSONContent[] } } }
    ).markdown;
    if (
      !mdParser ||
      offer.plain.length > MAX_MARKDOWN_PASTE_CHARS ||
      DEEP_QUOTE_RE.test(offer.plain)
    ) {
      return false;
    }
    try {
      const parsed = mdParser.parse(offer.plain);
      const safeNodes = wrapTopLevelInlineNodes(
        sanitizeJsonNodesForSchema(parsed?.content, editor.state.schema),
        editor.state.schema,
      );
      if (safeNodes.length === 0) return false;
      const validated = editor.state.schema.nodeFromJSON({ type: 'doc', content: safeNodes });
      if (!validated.textContent.trim()) return false;
      const $from = editor.state.doc.resolve(from);
      const $to = editor.state.doc.resolve(to);
      const inlineOnly =
        safeNodes.length === 1 &&
        safeNodes[0]?.type === 'paragraph' &&
        Array.isArray(safeNodes[0].content) &&
        safeNodes[0].content.length > 0 &&
        $from.sameParent($to) &&
        $from.parent.type.name === 'paragraph' &&
        $from.parent.content.size > to - from;
      return editor
        .chain()
        .focus()
        .insertContentAt({ from, to }, inlineOnly ? safeNodes[0]!.content! : safeNodes)
        .run();
    } catch {
      return false;
    }
  }

  return false;
}
