import { Node, NodeViewWrapper, ReactNodeViewRenderer, mergeAttributes } from '@tiptap/react';
import type { NodeViewProps } from '@tiptap/react';
import { useQuery } from '@tanstack/react-query';
import {
  ENTITY_MENTION_KINDS,
  ENTITY_UUID_PATTERN,
  ui,
  type EntityMentionKind,
  type LetterDetail,
  type ProjectDetail,
  type TaskDetail,
} from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';
import { Folder, FolderKanban, ListTodo, Mail } from 'lucide-react';

import { api, ApiError } from '../api-client.js';
import { projectNodePreviewKeys, useProjectNodePreview } from '../api/project-node-preview.js';
import { projectsKeys } from '../api/projects-list.js';
import { tasksKeys } from '../api/tasks-keys.js';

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

const VALID_KIND_SET: ReadonlySet<string> = new Set(ENTITY_MENTION_KINDS);
const VALID_UUID_RE = new RegExp(`^${ENTITY_UUID_PATTERN}$`, 'i');
const PORTAL_ENTITY_START_RE = new RegExp(
  `^portal://(task|letter|project|project_node)/(${ENTITY_UUID_PATTERN})`,
  'i',
);

/** Максимальная длина подписи чипа в поле ввода (полное название — в `title`). */
const CHIP_LABEL_MAX = 42;

/** Очищает подпись чипа от переводов строк и лишних пробелов. */
function sanitizeChipLabel(raw: string): string {
  return raw.replace(/[\r\n]+/g, ' ').trim();
}

/** Обрезает подпись чипа для компактности в строке ввода. */
function clipLabel(label: string): string {
  return label.length > CHIP_LABEL_MAX ? `${label.slice(0, CHIP_LABEL_MAX - 1)}…` : label;
}

/** Иконка вида сущности внутри живого чипа редактора. */
function EntityChipIcon({ kind }: { kind: EntityMentionKind }) {
  switch (kind) {
    case 'task':
      return <ListTodo className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />;
    case 'letter':
      return <Mail className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />;
    case 'project':
      return <FolderKanban className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />;
    case 'project_node':
      return <Folder className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />;
  }
}

/** Не ретраим 404 — для закрытых/удалённых сущностей сразу показываем заглушку. */
function retryNon404(count: number, error: unknown): boolean {
  return !(error instanceof ApiError && error.status === 404) && count < 2;
}

/**
 * Подгружает название сущности, если чип создан из `portal://<kind>/<id>` при
 * загрузке сообщения на правку или `Ctrl+V` (когда `label` пуст). Использует
 * общие ключи кэша — при наличии в кэше рендерит мгновенно без сетевого запроса.
 */
function useEntityChipLabel(
  kind: EntityMentionKind,
  id: string,
  initialLabel: string,
): { label: string; unavailable: boolean } {
  const needsFetch = initialLabel.length === 0 && VALID_UUID_RE.test(id);

  const taskQ = useQuery({
    queryKey: tasksKeys.detail(id),
    queryFn: () => api<TaskDetail>(`/tasks/${id}`),
    enabled: needsFetch && kind === 'task',
    retry: retryNon404,
    staleTime: 60_000,
  });

  const letterQ = useQuery({
    queryKey: ['correspondence', 'detail', id] as const,
    queryFn: () => api<LetterDetail>(`/letters/${id}`),
    enabled: needsFetch && kind === 'letter',
    retry: retryNon404,
    staleTime: 60_000,
  });

  const projectQ = useQuery({
    queryKey: projectsKeys.detail(id),
    queryFn: () => api<ProjectDetail>(`/projects/${id}`),
    enabled: needsFetch && kind === 'project',
    retry: retryNon404,
    staleTime: 60_000,
  });

  const nodeQ = useProjectNodePreview(id, needsFetch && kind === 'project_node');

  if (initialLabel.length > 0) {
    return { label: initialLabel, unavailable: false };
  }

  switch (kind) {
    case 'task':
      if (taskQ.data) return { label: taskQ.data.title, unavailable: false };
      if (taskQ.isError) return { label: ui.tasks.linkPreviewUnavailable, unavailable: true };
      return { label: ui.chat.entityMentions.kindLabels.task, unavailable: false };
    case 'letter':
      if (letterQ.data) {
        const prefix = letterQ.data.regNumber ? `${letterQ.data.regNumber} ` : '';
        return { label: `${prefix}${letterQ.data.subject}`.trim(), unavailable: false };
      }
      if (letterQ.isError) return { label: ui.letters.card.notFound, unavailable: true };
      return { label: ui.chat.entityMentions.kindLabels.letter, unavailable: false };
    case 'project':
      if (projectQ.data) return { label: projectQ.data.name, unavailable: false };
      if (projectQ.isError) {
        return { label: ui.chat.entityMentions.projectUnavailable, unavailable: true };
      }
      return { label: ui.chat.entityMentions.kindLabels.project, unavailable: false };
    case 'project_node':
      if (nodeQ.data) {
        const label =
          nodeQ.data.code && !nodeQ.data.name.startsWith(nodeQ.data.code)
            ? `${nodeQ.data.code} ${nodeQ.data.name}`
            : nodeQ.data.name;
        return { label, unavailable: false };
      }
      if (nodeQ.isError) {
        return { label: ui.chat.entityMentions.projectNodeUnavailable, unavailable: true };
      }
      return { label: ui.chat.entityMentions.kindLabels.project_node, unavailable: false };
  }
}

/** React NodeView живого чипа сущности в Tiptap (`RichChatField`, В6 #1395). */
function EntityLinkChipView({ node, selected }: NodeViewProps) {
  const rawKind = String(node.attrs.kind ?? 'task');
  const kind: EntityMentionKind = VALID_KIND_SET.has(rawKind)
    ? (rawKind as EntityMentionKind)
    : 'task';
  const id = String(node.attrs.id ?? '');
  const initialLabel = sanitizeChipLabel(String(node.attrs.label ?? ''));
  const { label, unavailable } = useEntityChipLabel(kind, id, initialLabel);
  const shown = clipLabel(label);

  return (
    <NodeViewWrapper
      as="span"
      data-rt-entity-kind={kind}
      data-rt-entity-id={id}
      title={label}
      className={cn(
        'rt-entity-link-chip mx-0.5 inline-flex max-w-[22rem] items-center gap-1 rounded-md border px-1.5 py-px align-baseline text-[13px] leading-snug font-medium select-none',
        unavailable
          ? 'border-border bg-muted text-muted-foreground'
          : 'border-primary/25 bg-primary/10 text-primary',
        selected && 'ring-2 ring-ring/60',
      )}
    >
      <EntityChipIcon kind={kind} />
      <span className="truncate">{shown}</span>
    </NodeViewWrapper>
  );
}

/**
 * Атомарный inline-узел ссылки на сущность портала (`portal://<kind>/<id>`, #1395):
 * в редакторе отображается живым чипом (иконка + название, удаляется целиком по Backspace),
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
          if (!VALID_KIND_SET.has(kind) || !VALID_UUID_RE.test(id)) return false;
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
    if (!VALID_KIND_SET.has(kind) || !VALID_UUID_RE.test(id)) return '';
    return `portal://${kind}/${id}`;
  },
});

export { projectNodePreviewKeys };
