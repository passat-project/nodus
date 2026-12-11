import { Folder } from 'lucide-react';
import { ui, type ProjectNodePreview } from '@nodus/contracts';

import { useProjectNodePreview } from '../../../shared/api/project-node-preview.js';
import {
  EntityInlineLink,
  EntityInlineSkeleton,
  EntityInlineUnavailable,
} from '../../../shared/chat/entity-inline-link.js';
import {
  cachedEntityLabel,
  registerEntityHoverPreview,
  registerLinkPreview,
  type EntityHoverCardBodyProps,
  type LinkPreviewProps,
} from '../../../shared/chat/link-previews.js';
import { openProjectFolderViaBridge } from '../../../shared/lib/card-bridge.js';
import { identityTone } from '../../../shared/ui/identity-tone.js';
import { NodeKindGlyph, NodeKindTile } from '../../../shared/ui/node-kind-icon.js';

/** Карточка-сводка папки структуры проекта в `HoverCard` при наведении (#1395). */
export function ProjectNodeHoverPreview({ node }: { node: ProjectNodePreview }) {
  return (
    <div className="space-y-2 text-left">
      <div className="flex items-center gap-2">
        {node.kindIcon && node.kindColor ? (
          <NodeKindTile icon={node.kindIcon} color={node.kindColor} className="size-6 rounded-md" />
        ) : (
          <span
            aria-hidden
            className="flex size-6 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-muted-foreground"
          >
            <Folder className="size-3.5" strokeWidth={1.75} />
          </span>
        )}
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground">
          {node.kindName ?? ui.chat.entityMentions.kindLabels.project_node}
        </span>
        {node.code ? (
          <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
            {node.code}
          </span>
        ) : null}
      </div>

      <p className="line-clamp-2 text-sm leading-snug font-medium text-foreground">{node.name}</p>

      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        <span className="truncate text-foreground/90">{node.projectName}</span>
        {node.parentName ? (
          <>
            <span className="text-border" aria-hidden>
              ·
            </span>
            <span className="truncate">{node.parentName}</span>
          </>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Инлайн-ссылка на папку структуры проекта в мессенджере и Ленте (#1395, В7):
 * разворачивает `portal://project_node/<id>` и `?cards=project_node:<id>` в иконку
 * вида папки и название с `HoverCard`. По клику открывает карточку проекта на
 * «Структуре» и раскрывает правую панель свойств папки (`openProjectFolderViaBridge`).
 */
export function ProjectNodeLinkPreview({ id, passive }: LinkPreviewProps) {
  const { data: node, isLoading, isError } = useProjectNodePreview(id);

  if (isLoading) {
    const instant = cachedEntityLabel('project_node', id);
    if (instant) {
      return (
        <EntityInlineLink
          href={`?cards=project_node:${id}`}
          icon={<Folder className="size-[0.8rem]" strokeWidth={1.75} />}
          title={instant}
          onClick={() => {}}
          passive={passive}
        />
      );
    }
    return <EntityInlineSkeleton />;
  }
  if (isError || !node) {
    return (
      <EntityInlineUnavailable
        icon={<Folder className="size-[0.8rem]" strokeWidth={1.75} />}
        label={ui.chat.entityMentions.projectNodeUnavailable}
      />
    );
  }

  return (
    <EntityInlineLink
      href={`?cards=project:${node.projectId}`}
      icon={
        node.kindIcon ? (
          <NodeKindGlyph icon={node.kindIcon} className="size-[0.8rem]" />
        ) : (
          <Folder className="size-[0.8rem]" strokeWidth={1.75} />
        )
      }
      iconToneClass={node.kindColor ? identityTone[node.kindColor].glyph : 'text-muted-foreground'}
      title={
        node.code && !node.name.startsWith(node.code) ? `${node.code} ${node.name}` : node.name
      }
      onClick={() => openProjectFolderViaBridge(node.projectId, node.id)}
      preview={<ProjectNodeHoverPreview node={node} />}
      passive={passive}
    />
  );
}

/** Содержимое `HoverCard` папки по `id` для живого чипа в композере (#1395). */
function ProjectNodeHoverCardById({ id }: EntityHoverCardBodyProps) {
  const { data: node, isLoading } = useProjectNodePreview(id);
  if (isLoading) return <EntityInlineSkeleton />;
  if (!node) {
    return (
      <p className="text-xs text-muted-foreground">
        {ui.chat.entityMentions.projectNodeUnavailable}
      </p>
    );
  }
  return <ProjectNodeHoverPreview node={node} />;
}

registerLinkPreview('project_node', ProjectNodeLinkPreview);
registerEntityHoverPreview('project_node', ProjectNodeHoverCardById);
