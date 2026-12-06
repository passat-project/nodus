import { useRef } from 'react';
import { Calendar, FolderKanban, Lock } from 'lucide-react';
import { ui, type ProjectListItem } from '@nodus/contracts';
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@nodus/ui/components/empty';
import { Skeleton } from '@nodus/ui/components/skeleton';

import { formatDate } from '../../../shared/lib/format.js';
import { primaryProjectRole } from '../../../shared/lib/project-role.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import { ProjectIdentityIcon } from '../../../shared/ui/project-identity-icon.js';
import { ProjectRoleChip, ProjectStatusChip } from '../../../shared/views/project-table-fields.js';
import { useInfiniteSentinel } from '../../../shared/views/use-infinite-sentinel.js';

export interface MobileProjectCardListProps {
  /** Проекты, отфильтрованные журналом. */
  projects: readonly ProjectListItem[];
  /** Идёт ли первичная загрузка. */
  isLoading: boolean;
  /** Есть ли следующая страница. */
  hasNextPage?: boolean;
  /** Идёт ли догрузка следующей страницы. */
  isFetchingNextPage?: boolean;
  /** Загрузка следующей страницы. */
  onLoadMore: () => void;
  /** Открытие карточки проекта. */
  onOpenProject: (projectId: string) => void;
  /** Заголовок пустого состояния. */
  emptyTitle: string;
}

/**
 * Одноколоночный мобильный список карточек проектов (`< 768px`, #1283):
 * показывает иконку/шифр, статус, название (до 2 строк), руководителя,
 * роль текущего пользователя и плановую дату окончания без горизонтального скролла.
 */
export function MobileProjectCardList({
  projects,
  isLoading,
  hasNextPage,
  isFetchingNextPage,
  onLoadMore,
  onOpenProject,
  emptyTitle,
}: MobileProjectCardListProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);

  useInfiniteSentinel(containerRef, sentinelRef, {
    hasNextPage,
    isFetchingNextPage,
    onLoadMore,
  });

  if (isLoading) {
    return (
      <div className="flex flex-col gap-2.5 p-3">
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-24 w-full rounded-xl" />
        ))}
      </div>
    );
  }

  if (projects.length === 0) {
    return (
      <div className="flex h-full items-center justify-center p-4">
        <Empty className="border-0">
          <EmptyMedia variant="icon">
            <FolderKanban className="size-4" />
          </EmptyMedia>
          <EmptyHeader>
            <EmptyTitle>{emptyTitle}</EmptyTitle>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  return (
    <div ref={containerRef} className="h-full overflow-y-auto px-3 pt-2.5 pb-24">
      <div className="flex flex-col gap-2.5">
        {projects.map((project) => {
          const hasRole = primaryProjectRole(project.myMembership) !== null;
          return (
            <button
              key={project.id}
              type="button"
              onClick={() => onOpenProject(project.id)}
              className="flex w-full flex-col gap-2 rounded-xl border border-border bg-card p-3 text-left transition-colors active:bg-accent/50"
            >
              {/* Верхняя строка: иконка, шифр/портфель, замок секретности и статус */}
              <div className="flex min-w-0 items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <ProjectIdentityIcon color={project.color} className="size-5 shrink-0" />
                  {project.code ? (
                    <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
                      {project.code}
                    </span>
                  ) : null}
                  {project.portfolio ? (
                    <span className="truncate text-xs text-muted-foreground">
                      {project.portfolio.name}
                    </span>
                  ) : null}
                  {project.visibility === 'secret' ? (
                    <Lock
                      aria-label={ui.projects.visibility.secret}
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                  ) : null}
                </div>
                <ProjectStatusChip project={project} />
              </div>

              {/* Название проекта */}
              <p className="line-clamp-2 text-sm leading-snug font-medium text-foreground wrap-anywhere">
                {project.name}
              </p>

              {/* Нижняя строка: руководитель (без искусственного потолка ширины), роль и срок */}
              <div className="flex min-w-0 items-center justify-between gap-2 pt-0.5">
                {project.manager ? (
                  <span className="flex min-w-0 flex-1 items-center gap-1.5">
                    <PersonAvatar
                      name={project.manager.displayName}
                      avatarUrl={project.manager.avatarUrl}
                      decorative
                      className="size-6 shrink-0"
                    />
                    <span className="min-w-0 truncate text-xs text-muted-foreground">
                      {project.manager.displayName}
                    </span>
                  </span>
                ) : (
                  <span />
                )}

                <div className="flex shrink-0 items-center gap-2">
                  {hasRole ? <ProjectRoleChip project={project} /> : null}
                  {project.endDate ? (
                    <span className="inline-flex items-center gap-1 font-mono text-xs text-muted-foreground tabular-nums">
                      <Calendar className="size-3" strokeWidth={1.75} />
                      {formatDate(project.endDate)}
                    </span>
                  ) : null}
                </div>
              </div>
            </button>
          );
        })}
      </div>
      <div ref={sentinelRef} className="h-4 w-full" aria-hidden />
      {isFetchingNextPage ? (
        <div className="py-2 text-center text-xs text-muted-foreground">{ui.common.loading}</div>
      ) : null}
    </div>
  );
}
