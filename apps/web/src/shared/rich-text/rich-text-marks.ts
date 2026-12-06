import { Mark, markInputRule, mergeAttributes } from '@tiptap/react';
import { isRichTextColor, RICH_TEXT_COLORS, type RichTextColor } from '@nodus/contracts';

declare module '@tiptap/react' {
  interface Commands<ReturnType> {
    nodusUnderline: {
      setUnderline: () => ReturnType;
      toggleUnderline: () => ReturnType;
      unsetUnderline: () => ReturnType;
    };
    nodusTextColor: {
      setTextColor: (tone: RichTextColor) => ReturnType;
      unsetTextColor: () => ReturnType;
    };
    nodusHighlight: {
      setHighlight: (tone?: RichTextColor) => ReturnType;
      toggleHighlight: (tone?: RichTextColor) => ReturnType;
      unsetHighlight: () => ReturnType;
    };
  }
}

const TONE_ALT = RICH_TEXT_COLORS.join('|');
const COLOR_OPEN_START_RE = new RegExp(`^\\{c:(${TONE_ALT})\\}`);
const BG_OPEN_START_RE = new RegExp(`^\\{bg:(${TONE_ALT})\\}`);

/** Находит парный закрывающий тег `{/c}` или `{/bg}` с учётом вложенности. */
function findPairedCloseIndex(
  src: string,
  openPrefix: string,
  closeTag: string,
  from: number,
): number {
  let depth = 1;
  let pos = from;
  while (pos < src.length) {
    const nextOpen = src.indexOf(openPrefix, pos);
    const nextClose = src.indexOf(closeTag, pos);
    if (nextClose === -1) return -1;
    if (nextOpen !== -1 && nextOpen < nextClose) {
      depth += 1;
      pos = nextOpen + openPrefix.length;
    } else {
      depth -= 1;
      if (depth === 0) return nextClose;
      pos = nextClose + closeTag.length;
    }
  }
  return -1;
}

/**
 * Подчёркивание (`<u>`) с двусторонней сериализацией в `++текст++` (ADR-0063, #720).
 * Заменяет встроенный `Underline` из `StarterKit` ради стабильного round-trip без raw HTML.
 */
export const NodusUnderline = Mark.create({
  name: 'underline',

  parseHTML() {
    return [
      { tag: 'u' },
      {
        style: 'text-decoration',
        consuming: false,
        getAttrs: (style) =>
          typeof style === 'string' && style.includes('underline') ? {} : false,
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return ['u', mergeAttributes(HTMLAttributes, { 'data-rt-u': '' }), 0];
  },

  addCommands() {
    return {
      setUnderline:
        () =>
        ({ commands }) =>
          commands.setMark(this.name),
      toggleUnderline:
        () =>
        ({ commands }) =>
          commands.toggleMark(this.name),
      unsetUnderline:
        () =>
        ({ commands }) =>
          commands.unsetMark(this.name),
    };
  },

  addKeyboardShortcuts() {
    return {
      'Mod-u': () => this.editor.commands.toggleUnderline(),
      'Mod-U': () => this.editor.commands.toggleUnderline(),
    };
  },

  addInputRules() {
    return [
      markInputRule({
        find: /(?:^|\s)(\+\+([^\s+][^+]*[^\s+]|[^\s+])\+\+)$/,
        type: this.type,
      }),
    ];
  },

  markdownTokenizer: {
    name: 'underline',
    level: 'inline',
    start: (src) => src.indexOf('++'),
    tokenize: (src, _tokens, lexer) => {
      const match = /^\+\+([^\s+\n](?:[^\n]*?[^\s+\n])?)\+\+/.exec(src);
      if (!match) return undefined;
      return {
        type: 'underline',
        raw: match[0],
        text: match[1]!,
        tokens: lexer.inlineTokens(match[1]!),
      };
    },
  },

  parseMarkdown: (token, helpers) => {
    const content = helpers.parseInline(token.tokens || []);
    return helpers.applyMark('underline', content);
  },

  renderMarkdown: (node, helpers) => {
    const content = helpers.renderChildren(node.content || []);
    return content ? `++${content}++` : '';
  },
});

/**
 * Семантический цвет текста (`{c:<tone>}...{/c}`) — закрытая палитра из 7 оттенков
 * на CSS-токенах темы «Инструмент» (`data-rt-color`), без inline `style` (ADR-0063).
 */
export const NodusTextColor = Mark.create({
  name: 'nodusTextColor',

  addAttributes() {
    return {
      tone: {
        default: null,
        parseHTML: (element) => {
          const attr = element.getAttribute('data-rt-color');
          return attr && isRichTextColor(attr) ? attr : null;
        },
        renderHTML: (attributes) => {
          const tone = typeof attributes.tone === 'string' ? attributes.tone : null;
          if (!tone || !isRichTextColor(tone)) return {};
          return { 'data-rt-color': tone, class: `rt-color-${tone}` };
        },
      },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-rt-color]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes), 0];
  },

  addCommands() {
    return {
      setTextColor:
        (tone: RichTextColor) =>
        ({ commands }) =>
          isRichTextColor(tone) ? commands.setMark(this.name, { tone }) : false,
      unsetTextColor:
        () =>
        ({ commands }) =>
          commands.unsetMark(this.name),
    };
  },

  markdownTokenizer: {
    name: 'nodusTextColor',
    level: 'inline',
    start: (src) => src.indexOf('{c:'),
    tokenize: (src, _tokens, lexer) => {
      const openMatch = COLOR_OPEN_START_RE.exec(src);
      if (!openMatch) return undefined;
      const tone = openMatch[1]!;
      const bodyStart = openMatch[0].length;
      const closeIdx = findPairedCloseIndex(src, '{c:', '{/c}', bodyStart);
      if (closeIdx === -1) return undefined;
      const inner = src.slice(bodyStart, closeIdx);
      return {
        type: 'nodusTextColor',
        raw: src.slice(0, closeIdx + 4),
        tone,
        text: inner,
        tokens: lexer.inlineTokens(inner),
      };
    },
  },

  parseMarkdown: (token, helpers) => {
    const tone = typeof token.tone === 'string' && isRichTextColor(token.tone) ? token.tone : null;
    const content = helpers.parseInline(token.tokens || []);
    return tone ? helpers.applyMark('nodusTextColor', content, { tone }) : content;
  },

  renderMarkdown: (node, helpers) => {
    const tone = typeof node.attrs?.tone === 'string' ? node.attrs.tone : null;
    const content = helpers.renderChildren(node.content || []);
    if (!content) return '';
    return tone && isRichTextColor(tone) ? `{c:${tone}}${content}{/c}` : content;
  },
});

/**
 * Семантическое выделение маркером (`{bg:<tone>}...{/bg}`, алиас ввода `==текст==` → `yellow`).
 * Использует только CSS-токены `--rt-bg-*` (`data-rt-bg`), контраст гарантирован в обеих темах.
 */
export const NodusHighlight = Mark.create({
  name: 'nodusHighlight',

  addAttributes() {
    return {
      tone: {
        default: 'yellow',
        parseHTML: (element) => {
          const attr = element.getAttribute('data-rt-bg');
          return attr && isRichTextColor(attr) ? attr : 'yellow';
        },
        renderHTML: (attributes) => {
          const tone =
            typeof attributes.tone === 'string' && isRichTextColor(attributes.tone)
              ? attributes.tone
              : 'yellow';
          return { 'data-rt-bg': tone, class: `rt-bg-${tone}` };
        },
      },
    };
  },

  parseHTML() {
    return [{ tag: 'mark[data-rt-bg]' }, { tag: 'mark' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['mark', mergeAttributes(HTMLAttributes), 0];
  },

  addCommands() {
    return {
      setHighlight:
        (tone: RichTextColor = 'yellow') =>
        ({ commands }) =>
          isRichTextColor(tone) ? commands.setMark(this.name, { tone }) : false,
      toggleHighlight:
        (tone: RichTextColor = 'yellow') =>
        ({ commands }) =>
          isRichTextColor(tone) ? commands.toggleMark(this.name, { tone }) : false,
      unsetHighlight:
        () =>
        ({ commands }) =>
          commands.unsetMark(this.name),
    };
  },

  addInputRules() {
    return [
      markInputRule({
        find: /(?:^|\s)(==([^\s=][^=]*[^\s=]|[^\s=])==)$/,
        type: this.type,
        getAttributes: () => ({ tone: 'yellow' }),
      }),
    ];
  },

  markdownTokenizer: {
    name: 'nodusHighlight',
    level: 'inline',
    start: (src) => {
      const a = src.indexOf('{bg:');
      const b = src.indexOf('==');
      if (a === -1) return b;
      if (b === -1) return a;
      return Math.min(a, b);
    },
    tokenize: (src, _tokens, lexer) => {
      const openMatch = BG_OPEN_START_RE.exec(src);
      if (openMatch) {
        const tone = openMatch[1]!;
        const bodyStart = openMatch[0].length;
        const closeIdx = findPairedCloseIndex(src, '{bg:', '{/bg}', bodyStart);
        if (closeIdx === -1) return undefined;
        const inner = src.slice(bodyStart, closeIdx);
        return {
          type: 'nodusHighlight',
          raw: src.slice(0, closeIdx + 5),
          tone,
          text: inner,
          tokens: lexer.inlineTokens(inner),
        };
      }
      const eqMatch = /^==([^\s=\n](?:[^\n]*?[^\s=\n])?)==/.exec(src);
      if (!eqMatch) return undefined;
      return {
        type: 'nodusHighlight',
        raw: eqMatch[0],
        tone: 'yellow',
        text: eqMatch[1]!,
        tokens: lexer.inlineTokens(eqMatch[1]!),
      };
    },
  },

  parseMarkdown: (token, helpers) => {
    const tone =
      typeof token.tone === 'string' && isRichTextColor(token.tone) ? token.tone : 'yellow';
    const content = helpers.parseInline(token.tokens || []);
    return helpers.applyMark('nodusHighlight', content, { tone });
  },

  renderMarkdown: (node, helpers) => {
    const tone =
      typeof node.attrs?.tone === 'string' && isRichTextColor(node.attrs.tone)
        ? node.attrs.tone
        : 'yellow';
    const content = helpers.renderChildren(node.content || []);
    if (!content) return '';
    return `{bg:${tone}}${content}{/bg}`;
  },
});
