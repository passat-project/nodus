import { BulletList } from '@tiptap/extension-list';
import { Paragraph } from '@tiptap/extension-paragraph';

import { escapeParagraphLeadingMarkers } from './rich-text-markdown-escape.js';

/**
 * Маркированный список Nodus (#1790): автопреобразование по вводу `- `/`* ` отключено —
 * в чате и описаниях ведущие `- `, `* `, `+ `, `# ` остаются обычным текстом (их
 * экранирует `NodusParagraph` при сериализации). Настоящий список создаётся
 * кнопкой панели, `Mod-Shift-8` или загрузкой готового Markdown-списка.
 */
export const NodusBulletList = BulletList.extend({
  addInputRules() {
    return [];
  },
});

type ParagraphRenderMarkdown = (
  node: Parameters<NonNullable<typeof Paragraph.config.renderMarkdown>>[0],
  helpers: Parameters<NonNullable<typeof Paragraph.config.renderMarkdown>>[1],
  ctx: Parameters<NonNullable<typeof Paragraph.config.renderMarkdown>>[2],
) => string;

/**
 * Paragraph с Markdown-сериализацией для WYSIWYG Nodus (#1790): текст абзаца
 * с ведущими `- `, `* `, `+ `, `# ` экранируется, чтобы после отправки/сохранения
 * символы оставались видимыми. Настоящие списки/заголовки — отдельные узлы
 * (`bulletList`, `heading`) и сериализуются штатно, без экранирования.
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
