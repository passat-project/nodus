import { AlertCircle } from 'lucide-react';
import { ui, type ProjectListItem } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@nodus/ui/components/empty';
import { Skeleton } from '@nodus/ui/components/skeleton';

import { ProjectIdentityIcon } from '../../../shared/ui/project-identity-icon.js';
import { ProjectRoleChip, ProjectStatusChip } from '../../../shared/views/project-table-fields.js';

export interface MobileEmployeeProjectsListProps {
  /** Отфильтрованный список проектов сотрудника. */
  projects: readonly ProjectListItem[];
  /** Идёт ли загрузка проектов. */
  isLoading: boolean;
  /** Загрузка завершилась ошибкой. */
  isError?: boolean;
  /** Повторная загрузка при ошибке. */
  onRetry?: () => void;
  /** Открытие карточки проекта. */
  onOpenProject: (projectId: string) => void;
}

/**
 * Одноколоночный мобильный список проектов в карточке сотрудника (W9-18):
 * скелетоны загрузки, экран ошибки с «Повторить», пустое состояние и карточки проектов.
 */
export function MobileEmployeeProjectsList({
  projects,
  isLoading,
  isError = false,
  onRetry,
  onOpenProject,
}: MobileEmployeeProjectsListProps) {
  if (isLoading) {
    return (
      <div className="flex flex-col gap-2 px-3 py-2">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-18 w-full rounded-xl" />
        ))}
      </div>
    );
  }

  if (isError) {
    return (
      <div className="flex h-full items-center justify-center p-4">
        <Empty className="border-0">
          <EmptyMedia variant="icon">
            <AlertCircle className="size-4" />
          </EmptyMedia>
          <EmptyHeader>
            <EmptyTitle>{ui.common.loadError}</EmptyTitle>
          </EmptyHeader>
          {onRetry ? (
            <EmptyContent>
              <Button variant="ghost" size="sm" onClick={onRetry}>
                {ui.common.retry}
              </Button>
            </EmptyContent>
          ) : null}
        </Empty>
      </div>
    );
  }

  if (projects.length === 0) {
    return (
      <div className="flex h-full items-center justify-center p-4">
        <p className="text-center text-sm text-muted-foreground">{ui.employees.noProjects}</p>
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto px-3 py-2">
      <div className="flex flex-col gap-2">
        {projects.map((project) => (
          <button
            key={project.id}
            type="button"
            onClick={() => onOpenProject(project.id)}
            className="flex w-full flex-col gap-1.5 rounded-xl border border-border bg-card p-3 text-left transition-colors active:bg-accent/50"
          >
            <div className="flex min-w-0 items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <ProjectIdentityIcon color={project.color} className="size-4 shrink-0" />
                <span className="truncate text-sm font-medium text-foreground">{project.name}</span>
              </div>
              <ProjectStatusChip project={project} />
            </div>
            <div className="flex items-center justify-between gap-2">
              {project.code ? (
                <span className="font-mono text-xs text-muted-foreground tabular-nums">
                  {project.code}
                </span>
              ) : (
                <span />
              )}
              <ProjectRoleChip project={project} />
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}
