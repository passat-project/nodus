import { BulletList, OrderedList } from '@tiptap/extension-list';
import { Paragraph } from '@tiptap/extension-paragraph';

import { toggleSmartList } from './rich-text-list-commands.js';
import { escapeParagraphLeadingMarkers } from './rich-text-markdown-escape.js';

/**
 * Маркированный список Nodus (#1790, #2005): автопреобразование по вводу `- `/`* `
 * отключено — в чате и описаниях ведущие `- `, `* `, `+ `, `# ` остаются обычным
 * текстом (их экранирует `NodusParagraph` при сериализации). Настоящий список
 * создаётся кнопкой панели, `Mod-Shift-8` (с разбиением выделенных `hardBreak`-строк)
 * или загрузкой готового Markdown-списка.
 */
export const NodusBulletList = BulletList.extend({
  addInputRules() {
    return [];
  },
  addKeyboardShortcuts() {
    return {
      'Mod-Shift-8': () => toggleSmartList(this.editor, 'bulletList'),
    };
  },
});

/**
 * Нумерованный список Nodus (#2005): автопреобразование по вводу `1. ` / `10. `
 * отключено (модель Telegram/Bitrix) — ведущие цифры с точкой/скобкой остаются
 * обычным текстом и экранируются `NodusParagraph` при сериализации. Настоящий
 * нумерованный список создаётся кнопкой панели, `Mod-Shift-7` (с разбиением
 * выделенных `hardBreak`-строк на отдельные пункты) или загрузкой готового Markdown.
 */
export const NodusOrderedList = OrderedList.extend({
  addInputRules() {
    return [];
  },
  addKeyboardShortcuts() {
    return {
      'Mod-Shift-7': () => toggleSmartList(this.editor, 'orderedList'),
    };
  },
});

type ParagraphRenderMarkdown = (
  node: Parameters<NonNullable<typeof Paragraph.config.renderMarkdown>>[0],
  helpers: Parameters<NonNullable<typeof Paragraph.config.renderMarkdown>>[1],
  ctx: Parameters<NonNullable<typeof Paragraph.config.renderMarkdown>>[2],
) => string;

/**
 * Paragraph с Markdown-сериализацией для WYSIWYG Nodus (#1790, #2005): текст абзаца
 * с ведущими `- `, `* `, `+ `, `1. `, `10) ` и `# ` экранируется, чтобы после
 * отправки/сохранения символы и цифры оставались видимым текстом. Настоящие списки
 * и заголовки — отдельные узлы (`bulletList`, `orderedList`, `heading`) и сериализуются
 * штатно, без экранирования.
 */
export const NodusParagraph = Paragraph.extend({
  renderMarkdown(node, helpers, ctx) {
    const parent = (this as unknown as { parent?: ParagraphRenderMarkdown }).parent;
    const rendered = parent
      ? parent(node, helpers, ctx)
      : helpers.renderChildren(Array.isArray(node?.content) ? node.content : []);
    return escapeParagraphLeadingMarkers(rendered);
  },
});
