import { Extension, Node, mergeAttributes, type Extensions } from '@tiptap/react';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import { Placeholder } from '@tiptap/extensions';
import { Markdown } from '@tiptap/markdown';
import StarterKit from '@tiptap/starter-kit';
import { Marked, type marked } from 'marked';
import { buildMentionToken } from '@nodus/contracts';

import { NodusEntityLink } from './nodus-entity-link.js';
import { NodusKeepDragSelection } from './rich-text-drag-selection.js';
import { NodusBulletList, NodusOrderedList, NodusParagraph } from './rich-text-nodes.js';
import { NodusHighlight, NodusTextColor, NodusUnderline } from './rich-text-marks.js';

export { NodusEntityLink } from './nodus-entity-link.js';
export {
  plainTextToParagraphNodes,
  toggleSmartList,
  type SmartListKind,
} from './rich-text-list-commands.js';
export { handleSmartRichPaste } from './rich-text-paste-bridge.js';
export type { PasteOffer, PasteOfferAction, SmartRichPasteOptions } from './rich-text-paste.js';
export {
  RichTextPasteBar,
  useRichTextPasteControlRef,
  useRichTextPasteOffer,
  type RichTextPasteControl,
} from './rich-text-paste-bar.js';
export {
  escapeLeadingHeadingLines,
  escapeLeadingPlusListLines,
  escapeParagraphLeadingMarkers,
  escapeRichTextMarkers,
  type RichTextMarkdownProfile,
} from './rich-text-markdown-escape.js';
export { NodusKeepDragSelection } from './rich-text-drag-selection.js';
export { NodusBulletList, NodusOrderedList, NodusParagraph } from './rich-text-nodes.js';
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

const FORMATTING_SHORTCUTS_KEY = new PluginKey('nodusFormattingShortcuts');

/**
 * Раскладконезависимые горячие клавиши форматирования (`Ctrl/Cmd + B/I/U/E/Shift+S`)
 * и отмены/повтора (`Ctrl/Cmd + Z/Y`) по физическому `event.code` (#1308).
 *
 * ProseMirror сопоставляет `Mod-b`/`Mod-i`/`Mod-u` по символу `event.key`, поэтому на
 * русской раскладке (`и`/`ш`/`г`) форматирование не срабатывало, а `Ctrl+U`/`Ctrl+I`
 * уходили браузеру (исходный код / боковая панель с уводом фокуса).
 */
export const NodusFormattingShortcuts = Extension.create({
  name: 'nodusFormattingShortcuts',

  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      new Plugin({
        key: FORMATTING_SHORTCUTS_KEY,
        props: {
          handleKeyDown: (_view, event) => {
            if (!(event.ctrlKey || event.metaKey) || event.altKey || event.isComposing) {
              return false;
            }
            // Ctrl+A / Ctrl+Ф: для одиночного параграфа выделяем строго границы текста
            // (TextSelection), а не блок целиком (AllSelection), чтобы визуальное
            // выделение и плавающая панель не растягивались на пустой хвост композера (#1310).
            if (!event.shiftKey && event.code === 'KeyA') {
              event.preventDefault();
              if (!event.repeat) {
                const { doc } = editor.state;
                const first = doc.firstChild;
                if (
                  doc.childCount === 1 &&
                  first?.type.name === 'paragraph' &&
                  first.content.size > 0
                ) {
                  editor.view.dispatch(
                    editor.state.tr.setSelection(
                      TextSelection.create(doc, 1, 1 + first.content.size),
                    ),
                  );
                } else {
                  editor.commands.selectAll();
                }
              }
              return true;
            }
            // При автоповторе (`event.repeat`) всё равно гасим событие (`preventDefault` + `true`),
            // чтобы Ctrl+U/I не просачивались в браузер и в штатный `prosemirror-keymap`,
            // но саму команду переключения марки не дублируем (#1308).
            const toggleFormat = (): boolean => {
              if (!event.shiftKey && event.code === 'KeyB') {
                if (!event.repeat) editor.commands.toggleBold();
                return true;
              }
              if (!event.shiftKey && event.code === 'KeyI') {
                if (!event.repeat) editor.commands.toggleItalic();
                return true;
              }
              if (!event.shiftKey && event.code === 'KeyU') {
                if (!event.repeat) editor.commands.toggleUnderline();
                return true;
              }
              if (!event.shiftKey && event.code === 'KeyE') {
                if (!event.repeat) editor.commands.toggleCode();
                return true;
              }
              if (event.shiftKey && event.code === 'KeyS') {
                if (!event.repeat) editor.commands.toggleStrike();
                return true;
              }
              return false;
            };
            if (toggleFormat()) {
              event.preventDefault();
              return true;
            }
            // Undo/Redo на нелатинской раскладке (на латинице работают штатные биндинги StarterKit).
            if (!/^[zy]$/i.test(event.key)) {
              if (!event.shiftKey && event.code === 'KeyZ') {
                event.preventDefault();
                editor.commands.undo();
                return true;
              }
              if (
                (event.shiftKey && event.code === 'KeyZ') ||
                (!event.shiftKey && event.code === 'KeyY')
              ) {
                event.preventDefault();
                editor.commands.redo();
                return true;
              }
            }
            return false;
          },
        },
      }),
    ];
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

  // Изолированный экземпляр Marked на каждый редактор (W16-09): без него @tiptap/markdown
  // мутирует глобальный синглтон `marked`, накапливая токенизаторы и протекая NodusMention
  // из чат-редактора в редактор документов.
  const isolatedMarked = new Marked({ gfm: true, breaks: true }) as unknown as typeof marked;

  const base: Extensions = [
    StarterKit.configure({
      underline: false,
      paragraph: false,
      bulletList: false,
      orderedList: false,
      heading: isChat ? false : { levels: [2, 3] },
      horizontalRule: isChat ? false : {},
      link: {
        openOnClick: false,
        autolink: true,
        protocols: ['http', 'https', 'mailto'],
      },
    }),
    NodusParagraph,
    NodusBulletList,
    NodusOrderedList,
    Markdown.configure({
      marked: isolatedMarked,
      markedOptions: { gfm: true, breaks: true },
    }),
    NodusUnderline,
    NodusTextColor,
    NodusHighlight,
    NodusFormattingShortcuts,
    NodusKeepDragSelection,
    // Таблицы включены и в профиле `chat` для умной вставки (Ctrl+V Markdown/HTML/TSV),
    // при этом кнопка ручной вставки в тулбаре чата скрыта (`isDoc`).
    Table.configure({ resizable: false }),
    TableRow,
    TableHeader,
    TableCell,
    Placeholder.configure({ placeholder }),
  ];

  if (isChat) {
    return [...base, NodusMention, NodusEntityLink];
  }

  return [...base, TaskList, TaskItem.configure({ nested: true })];
}
