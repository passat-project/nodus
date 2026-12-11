import { FolderKanban } from 'lucide-react';
import { ui, type ProjectDetail } from '@nodus/contracts';

import { useOpenCard } from '../../../app/shell/use-card-stack.js';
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
import { identityTone } from '../../../shared/ui/identity-tone.js';
import { ProjectIdentityIcon } from '../../../shared/ui/project-identity-icon.js';
import { useProjectDetail } from '../api/projects-api.js';

/** Карточка-сводка проекта в `HoverCard` при наведении на инлайн-ссылку (#1395). */
export function ProjectHoverPreview({ project }: { project: ProjectDetail }) {
  const statusLabel = ui.projects.status[project.status] ?? project.status;
  return (
    <div className="space-y-2 text-left">
      <div className="flex items-center gap-2">
        <ProjectIdentityIcon
          color={project.color}
          className="size-6 rounded-md"
          iconClassName="size-[0.75rem]"
        />
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground">
          {project.type?.name ?? ui.chat.entityMentions.kindLabels.project}
        </span>
        {project.code ? (
          <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
            {project.code}
          </span>
        ) : null}
      </div>

      <p className="line-clamp-2 text-sm leading-snug font-medium text-foreground">
        {project.name}
      </p>

      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        <span className="text-foreground/90">{statusLabel}</span>
        {project.manager ? (
          <>
            <span className="text-border" aria-hidden>
              ·
            </span>
            <span className="truncate">{project.manager.displayName}</span>
          </>
        ) : null}
      </div>

      {project.description ? (
        <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
          {project.description}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Инлайн-ссылка на проект в мессенджере и Ленте (#1395):
 * разворачивает `portal://project/<id>` и `?cards=project:<id>` в иконку проекта
 * и кликабельное название с `HoverCard`. Нет доступа — нейтральная заглушка без названия.
 */
export function ProjectLinkPreview({ id, passive }: LinkPreviewProps) {
  const { data: project, isLoading, isError } = useProjectDetail(id);
  const openCard = useOpenCard();

  if (isLoading) {
    const instant = cachedEntityLabel('project', id);
    if (instant) {
      return (
        <EntityInlineLink
          href={`?cards=project:${id}`}
          icon={<FolderKanban className="size-[0.8rem]" strokeWidth={1.75} />}
          title={instant}
          onClick={() => openCard({ kind: 'project', id })}
          passive={passive}
        />
      );
    }
    return <EntityInlineSkeleton />;
  }
  if (isError || !project) {
    return (
      <EntityInlineUnavailable
        icon={<FolderKanban className="size-[0.8rem]" strokeWidth={1.75} />}
        label={ui.chat.entityMentions.projectUnavailable}
      />
    );
  }

  return (
    <EntityInlineLink
      href={`?cards=project:${project.id}`}
      icon={<FolderKanban className="size-[0.8rem]" strokeWidth={1.75} />}
      iconToneClass={identityTone[project.color].glyph}
      title={project.name}
      onClick={() => openCard({ kind: 'project', id: project.id })}
      preview={<ProjectHoverPreview project={project} />}
      passive={passive}
    />
  );
}

/** Содержимое `HoverCard` проекта по `id` для живого чипа в композере (#1395). */
function ProjectHoverCardById({ id }: EntityHoverCardBodyProps) {
  const { data: project, isLoading } = useProjectDetail(id);
  if (isLoading) return <EntityInlineSkeleton />;
  if (!project) {
    return (
      <p className="text-xs text-muted-foreground">{ui.chat.entityMentions.projectUnavailable}</p>
    );
  }
  return <ProjectHoverPreview project={project} />;
}

registerLinkPreview('project', ProjectLinkPreview);
registerEntityHoverPreview('project', ProjectHoverCardById);
