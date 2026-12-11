import { Node, ReactNodeViewRenderer, mergeAttributes } from '@tiptap/react';
import { ENTITY_UUID_PATTERN, type EntityMentionKind } from '@nodus/contracts';

import { projectNodePreviewKeys } from '../api/project-node-preview.js';
import {
  EntityLinkChipView,
  VALID_ENTITY_KIND_SET,
  VALID_ENTITY_UUID_RE,
  sanitizeChipLabel,
} from './nodus-entity-link-view.js';

declare module '@tiptap/react' {
  interface Commands<ReturnType> {
    nodusEntityLink: {
      insertEntityLink: (attrs: {
        kind: EntityMentionKind;
        id: string;
        label?: string;
      }) => ReturnType;
    };
  }
}

const PORTAL_ENTITY_START_RE = new RegExp(
  `^portal://(task|letter|project|project_node)/(${ENTITY_UUID_PATTERN})`,
  'i',
);

/**
 * Атомарный inline-узел ссылки на сущность портала (`portal://<kind>/<id>`, #1395):
 * в редакторе отображается живым чипом (иконка + название + `HoverCard` + кнопка `×`),
 * сериализуется в канонический wire-URI `portal://<kind>/<id>` и восстанавливается обратно
 * при открытии сообщения на правку или загрузке черновика.
 */
export const NodusEntityLink = Node.create({
  name: 'nodusEntityLink',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      kind: {
        default: 'task',
        parseHTML: (el) => el.getAttribute('data-rt-entity-kind'),
        renderHTML: (attrs) =>
          typeof attrs.kind === 'string' ? { 'data-rt-entity-kind': attrs.kind } : {},
      },
      id: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-rt-entity-id'),
        renderHTML: (attrs) =>
          typeof attrs.id === 'string' ? { 'data-rt-entity-id': attrs.id } : {},
      },
      label: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-rt-entity-label') ?? '',
        renderHTML: (attrs) =>
          typeof attrs.label === 'string' && attrs.label.length > 0
            ? { 'data-rt-entity-label': attrs.label }
            : {},
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'span[data-rt-entity-kind][data-rt-entity-id]',
        getAttrs: (el) => {
          if (!(el instanceof HTMLElement)) return false;
          const kind = el.getAttribute('data-rt-entity-kind')?.trim() ?? '';
          const id = el.getAttribute('data-rt-entity-id')?.trim().toLowerCase() ?? '';
          if (!VALID_ENTITY_KIND_SET.has(kind) || !VALID_ENTITY_UUID_RE.test(id)) return false;
          const label = sanitizeChipLabel(el.getAttribute('data-rt-entity-label') ?? '');
          return { kind, id, label };
        },
      },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    const label = sanitizeChipLabel(String(node.attrs.label ?? ''));
    const kind = String(node.attrs.kind ?? 'task');
    const id = String(node.attrs.id ?? '');
    return [
      'span',
      mergeAttributes(HTMLAttributes, { class: 'rt-entity-link-chip' }),
      label || `portal://${kind}/${id}`,
    ];
  },

  renderText({ node }) {
    const label = sanitizeChipLabel(String(node.attrs.label ?? ''));
    if (label) return label;
    return `portal://${String(node.attrs.kind ?? '')}/${String(node.attrs.id ?? '')}`;
  },

  addNodeView() {
    return ReactNodeViewRenderer(EntityLinkChipView);
  },

  addCommands() {
    return {
      insertEntityLink:
        (attrs) =>
        ({ commands }) =>
          commands.insertContent([
            {
              type: this.name,
              attrs: {
                kind: attrs.kind,
                id: attrs.id.toLowerCase(),
                label: sanitizeChipLabel(attrs.label ?? ''),
              },
            },
            { type: 'text', text: ' ' },
          ]),
    };
  },

  markdownTokenizer: {
    name: 'nodusEntityLink',
    level: 'inline',
    start: (src) => src.indexOf('portal://'),
    tokenize: (src) => {
      const match = PORTAL_ENTITY_START_RE.exec(src);
      if (!match) return undefined;
      return {
        type: 'nodusEntityLink',
        raw: match[0],
        kind: match[1]!.toLowerCase(),
        id: match[2]!.toLowerCase(),
      };
    },
  },

  parseMarkdown: (token) => ({
    type: 'nodusEntityLink',
    attrs: {
      kind: typeof token.kind === 'string' ? token.kind : 'task',
      id: typeof token.id === 'string' ? token.id : '',
      label: '',
    },
  }),

  renderMarkdown: (node) => {
    const kind = typeof node.attrs?.kind === 'string' ? node.attrs.kind.trim().toLowerCase() : '';
    const id = typeof node.attrs?.id === 'string' ? node.attrs.id.trim().toLowerCase() : '';
    if (!VALID_ENTITY_KIND_SET.has(kind) || !VALID_ENTITY_UUID_RE.test(id)) return '';
    return `portal://${kind}/${id}`;
  },
});

export { projectNodePreviewKeys };
