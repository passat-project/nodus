import { Pin } from 'lucide-react';
import { ui, type ProjectListItem } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

/**
 * Кнопка или тихий индикатор закрепления проекта («скрепка») в колонке названия:
 * закреплённый проект всегда отмечен залитой иконкой; при переданном `onTogglePin`
 * для незакреплённого скрепка проявляется на ховере строки (переключение в 1 клик).
 */
export function ProjectPinControl({
  project,
  onTogglePin,
}: {
  project: ProjectListItem;
  onTogglePin?: (project: ProjectListItem) => void;
}) {
  const pinned = Boolean(project.isPinned);
  if (!onTogglePin) {
    if (!pinned) return null;
    return (
      <span
        className="flex shrink-0 items-center text-primary"
        title={ui.projects.pinnedLabel}
        aria-label={ui.projects.pinnedLabel}
      >
        <Pin className="size-[0.7rem] fill-current" strokeWidth={1.75} aria-hidden />
      </span>
    );
  }
  const label = pinned ? ui.projects.unpinProject : ui.projects.pinProject;
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pinned}
      title={label}
      onClick={(e) => {
        e.stopPropagation();
        onTogglePin(project);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
      }}
      className={cn(
        'flex size-[1.2rem] shrink-0 items-center justify-center rounded-md transition-opacity',
        pinned
          ? 'text-primary opacity-100 hover:bg-accent'
          : 'text-muted-foreground opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 hover:bg-accent hover:text-foreground',
      )}
    >
      <Pin className={cn('size-[0.7rem]', pinned && 'fill-current')} strokeWidth={1.75} />
    </button>
  );
}
