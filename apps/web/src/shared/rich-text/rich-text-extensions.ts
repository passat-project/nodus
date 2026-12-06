import { Node, mergeAttributes, type Extensions } from '@tiptap/react';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import { Placeholder } from '@tiptap/extensions';
import { Markdown } from '@tiptap/markdown';
import StarterKit from '@tiptap/starter-kit';
import { buildMentionToken } from '@nodus/contracts';

import { NodusHighlight, NodusTextColor, NodusUnderline } from './rich-text-marks.js';

export { NodusHighlight, NodusTextColor, NodusUnderline } from './rich-text-marks.js';

declare module '@tiptap/react' {
  interface Commands<ReturnType> {
    nodusMention: {
      insertMention: (attrs: { id: string; label: string }) => ReturnType;
    };
  }
}

const MENTION_START_RE =
  /^@\[([^\]\n]*)\]\(user:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|all)\)/i;
/** Строгий белый список id упоминания (UUID или сентинел all) — защита от инъекции через HTML-paste. */
const VALID_MENTION_ID_RE =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|all)$/i;

/** Очищает подпись чипа упоминания от закрывающей скобки и переводов строк. */
function sanitizeMentionLabel(raw: string): string {
  return raw.replace(/[\]\r\n]+/g, ' ').trim();
}

/**
 * Атомарный inline-узел `@упоминания` для чат-композера (`@[label](user:uuid|all)`).
 * Backspace/Delete сносит чип целиком, клик открывает поповер переименования склонения.
 */
export const NodusMention = Node.create({
  name: 'nodusMention',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      id: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-rt-mention-id'),
        renderHTML: (attrs) =>
          typeof attrs.id === 'string' ? { 'data-rt-mention-id': attrs.id } : {},
      },
      label: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-rt-mention-label') ?? el.textContent ?? '',
        renderHTML: (attrs) =>
          typeof attrs.label === 'string' ? { 'data-rt-mention-label': attrs.label } : {},
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'span[data-rt-mention-id]',
        // Отсекаем поддельные data-rt-mention-id при HTML-вставке (security-ревью #720).
        getAttrs: (el) => {
          if (!(el instanceof HTMLElement)) return false;
          const rawId = el.getAttribute('data-rt-mention-id')?.trim().toLowerCase() ?? '';
          if (!VALID_MENTION_ID_RE.test(rawId)) return false;
          const rawLabel = el.getAttribute('data-rt-mention-label') ?? el.textContent ?? '';
          return { id: rawId, label: sanitizeMentionLabel(rawLabel) || '@' };
        },
      },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    const label = typeof node.attrs.label === 'string' ? node.attrs.label : '';
    return ['span', mergeAttributes(HTMLAttributes, { class: 'rt-mention-chip' }), label || '@'];
  },

  renderText({ node }) {
    const label = typeof node.attrs.label === 'string' ? node.attrs.label : '';
    return label || '@';
  },

  addCommands() {
    return {
      insertMention:
        (attrs) =>
        ({ commands }) =>
          commands.insertContent([
            { type: this.name, attrs },
            { type: 'text', text: ' ' },
          ]),
    };
  },

  markdownTokenizer: {
    name: 'nodusMention',
    level: 'inline',
    start: (src) => src.indexOf('@['),
    tokenize: (src) => {
      const match = MENTION_START_RE.exec(src);
      if (!match) return undefined;
      return {
        type: 'nodusMention',
        raw: match[0],
        label: match[1]!,
        id: match[2]!.toLowerCase(),
      };
    },
  },

  parseMarkdown: (token) => ({
    type: 'nodusMention',
    attrs: {
      id: typeof token.id === 'string' ? token.id : '',
      label: typeof token.label === 'string' ? token.label : '',
    },
  }),

  renderMarkdown: (node) => {
    const id = typeof node.attrs?.id === 'string' ? node.attrs.id.trim().toLowerCase() : '';
    const rawLabel = typeof node.attrs?.label === 'string' ? node.attrs.label : '';
    const label = sanitizeMentionLabel(rawLabel);
    if (!id || !VALID_MENTION_ID_RE.test(id)) return label;
    return buildMentionToken(label, id);
  },
});

export interface RichTextExtensionOptions {
  /** Профиль редактора: chat (компактный мессенджер) | document (задачи/проекты). */
  profile: 'chat' | 'document';
  /** Подсказка пустого поля ввода. */
  placeholder?: string;
}

/**
 * Собирает единый набор расширений Tiptap v3 для выбранного профиля (ADR-0063, #720).
 * Все профили делят общие `NodusUnderline`, `NodusTextColor` и `NodusHighlight`.
 */
export function createRichTextExtensions({
  profile,
  placeholder = '',
}: RichTextExtensionOptions): Extensions {
  const isChat = profile === 'chat';

  const base: Extensions = [
    StarterKit.configure({
      underline: false,
      heading: isChat ? false : { levels: [2, 3] },
      horizontalRule: isChat ? false : {},
      link: {
        openOnClick: false,
        autolink: true,
        protocols: ['http', 'https', 'mailto'],
      },
    }),
    Markdown.configure({
      markedOptions: { gfm: true, breaks: true },
    }),
    NodusUnderline,
    NodusTextColor,
    NodusHighlight,
    Placeholder.configure({ placeholder }),
  ];

  if (isChat) {
    return [...base, NodusMention];
  }

  return [
    ...base,
    TaskList,
    TaskItem.configure({ nested: true }),
    Table.configure({ resizable: false }),
    TableRow,
    TableHeader,
    TableCell,
  ];
}
