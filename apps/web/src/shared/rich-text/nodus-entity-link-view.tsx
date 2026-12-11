import { NodeViewWrapper } from '@tiptap/react';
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
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@nodus/ui/components/hover-card';
import { cn } from '@nodus/ui/lib/utils';
import { Folder, FolderKanban, ListTodo, Mail, X } from 'lucide-react';

import { api, ApiError } from '../api-client.js';
import { lettersKeys } from '../api/letters-keys.js';
import { useProjectNodePreview } from '../api/project-node-preview.js';
import { projectsKeys } from '../api/projects-list.js';
import { tasksKeys } from '../api/tasks-keys.js';
import { entityHoverPreviewFor, rememberEntityLabel } from '../chat/link-previews.js';

export const VALID_ENTITY_KIND_SET: ReadonlySet<string> = new Set(ENTITY_MENTION_KINDS);
export const VALID_ENTITY_UUID_RE = new RegExp(`^${ENTITY_UUID_PATTERN}$`, 'i');

/** Максимальная длина подписи чипа в поле ввода (полное название — в `HoverCard` / `title`). */
const CHIP_LABEL_MAX = 42;

/** Очищает подпись чипа от переводов строк и лишних пробелов. */
export function sanitizeChipLabel(raw: string): string {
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
  const needsFetch = initialLabel.length === 0 && VALID_ENTITY_UUID_RE.test(id);

  const taskQ = useQuery({
    queryKey: tasksKeys.detail(id),
    queryFn: () => api<TaskDetail>(`/tasks/${id}`),
    enabled: needsFetch && kind === 'task',
    retry: retryNon404,
    staleTime: 60_000,
  });

  const letterQ = useQuery({
    queryKey: lettersKeys.detail(id),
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

/** React NodeView живого чипа сущности в Tiptap (`RichChatField`, В6 #1395):
 *  - `display: inline` (без `inline-flex` + `overflow: hidden`) выравнивает текст
 *    чипа пиксел в пиксел на одной базовой линии с окружающим текстом композера;
 *  - наведение показывает `HoverCard` с живыми метаданными сущности;
 *  - кнопка `×` внутри чипа удаляет ссылку в 1 клик без ловли курсора. */
export function EntityLinkChipView({ node, selected, deleteNode }: NodeViewProps) {
  const rawKind = String(node.attrs.kind ?? 'task');
  const kind: EntityMentionKind = VALID_ENTITY_KIND_SET.has(rawKind)
    ? (rawKind as EntityMentionKind)
    : 'task';
  const id = String(node.attrs.id ?? '');
  const initialLabel = sanitizeChipLabel(String(node.attrs.label ?? ''));
  const { label, unavailable } = useEntityChipLabel(kind, id, initialLabel);
  if (!unavailable && label && VALID_ENTITY_UUID_RE.test(id)) {
    rememberEntityLabel(kind, id, label);
  }
  const shown = clipLabel(label);
  const HoverBody =
    !unavailable && VALID_ENTITY_UUID_RE.test(id) ? entityHoverPreviewFor(kind) : undefined;

  const chip = (
    <span
      data-rt-entity-kind={kind}
      data-rt-entity-id={id}
      title={HoverBody ? undefined : label}
      className={cn(
        'rt-entity-link-chip group/chip mx-0.5 inline rounded-md border px-1.5 py-px text-sm leading-snug font-medium select-none',
        unavailable
          ? 'border-border bg-muted text-muted-foreground'
          : 'border-primary/25 bg-primary/10 text-primary',
        selected && 'ring-2 ring-ring/60',
      )}
    >
      <span className="mr-1 inline-flex align-[-0.18em]">
        <EntityChipIcon kind={kind} />
      </span>
      <span>{shown}</span>
      <button
        type="button"
        contentEditable={false}
        aria-label={ui.chat.entityMentions.removeLink}
        title={ui.chat.entityMentions.removeLink}
        onMouseDown={(event) => {
          event.preventDefault();
          event.stopPropagation();
          deleteNode();
        }}
        className="ml-1 inline-flex size-4 cursor-pointer items-center justify-center rounded-sm align-[-0.18em] opacity-55 transition-opacity hover:bg-primary/15 hover:opacity-100"
      >
        <X className="size-3" strokeWidth={2} aria-hidden />
      </button>
    </span>
  );

  return (
    <NodeViewWrapper as="span" className="inline">
      {HoverBody ? (
        <HoverCard openDelay={350} closeDelay={120}>
          <HoverCardTrigger asChild>{chip}</HoverCardTrigger>
          <HoverCardContent
            side="top"
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
          >
            <HoverBody id={id} />
          </HoverCardContent>
        </HoverCard>
      ) : (
        chip
      )}
    </NodeViewWrapper>
  );
}
