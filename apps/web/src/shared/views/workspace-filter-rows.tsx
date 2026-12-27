import { Building2, Columns3, Pencil, Pin, Trash2 } from 'lucide-react';
import { filtersStrings, ui, type SavedView } from '@nodus/contracts';
import { Tooltip, TooltipContent, TooltipTrigger } from '@nodus/ui/components/tooltip';
import { cn } from '@nodus/ui/lib/utils';

/** Строка встроенного пресета в левой колонке панели фильтров (#1319). */
export function WorkspacePresetRow({
  label,
  active,
  pinned,
  onSelect,
  onTogglePin,
}: {
  label: string;
  active: boolean;
  pinned: boolean;
  onSelect: () => void;
  onTogglePin: () => void;
}) {
  return (
    <div
      className={cn(
        'group flex items-center gap-1 rounded-md px-1.5 py-1 hover:bg-accent/60',
        active && 'bg-accent',
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        className={cn(
          'min-w-0 flex-1 text-left text-body-xs leading-5',
          active ? 'font-medium text-foreground' : 'text-secondary-foreground',
        )}
      >
        {label}
      </button>
      <button
        type="button"
        onClick={onTogglePin}
        aria-label={pinned ? ui.filters.unpin : ui.filters.pin}
        title={pinned ? ui.filters.unpin : ui.filters.pin}
        className={cn(
          'shrink-0 rounded p-1 transition-opacity',
          pinned
            ? 'text-primary'
            : 'text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-foreground',
        )}
      >
        <Pin className={cn('size-3', pinned && 'fill-current')} strokeWidth={1.75} />
      </button>
    </div>
  );
}

/** Строка сохранённого (личного или общего) фильтра с бейджем колонок и действиями (#1319). */
export function WorkspaceSavedViewRow({
  view,
  active,
  pinned,
  canDelete,
  canEdit,
  columnsMode = 'columns',
  onSelect,
  onTogglePin,
  onEdit,
  onDelete,
}: {
  view: SavedView;
  active: boolean;
  pinned: boolean;
  canDelete: boolean;
  canEdit: boolean;
  /** Режим подписей сохранённого состава полей: колонки таблицы или поля карточек канбана (#1925). */
  columnsMode?: 'columns' | 'card_fields';
  onSelect: () => void;
  onTogglePin: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const p = filtersStrings.panel;
  return (
    <div
      className={cn(
        'group flex items-center gap-1 rounded-md px-1.5 py-1 hover:bg-accent/60',
        active && 'bg-accent',
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        className={cn(
          'flex min-w-0 flex-1 items-center gap-1.5 text-left text-body-xs leading-5',
          active ? 'font-medium text-foreground' : 'text-secondary-foreground',
        )}
      >
        {view.level === 'company' || view.level === 'project' ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Building2 className="size-3 shrink-0 text-muted-foreground" strokeWidth={1.75} />
            </TooltipTrigger>
            <TooltipContent>{p.companyBadgeTooltip}</TooltipContent>
          </Tooltip>
        ) : null}
        <span className="min-w-0 flex-1">{view.name}</span>
      </button>
      {view.includeColumns ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Columns3 className="size-3 shrink-0 text-muted-foreground" strokeWidth={1.75} />
          </TooltipTrigger>
          <TooltipContent>
            {columnsMode === 'card_fields' ? p.cardFieldsBadgeTooltip : p.columnsBadgeTooltip}
          </TooltipContent>
        </Tooltip>
      ) : null}
      <button
        type="button"
        onClick={onTogglePin}
        aria-label={pinned ? ui.filters.unpin : ui.filters.pin}
        title={pinned ? ui.filters.unpin : ui.filters.pin}
        className={cn(
          'shrink-0 rounded p-0.5 transition-opacity',
          pinned
            ? 'text-primary'
            : 'text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-foreground',
        )}
      >
        <Pin className={cn('size-3', pinned && 'fill-current')} strokeWidth={1.75} />
      </button>
      {canEdit ? (
        <button
          type="button"
          onClick={onEdit}
          aria-label={`${p.openAdvanced}: ${view.name}`}
          className="shrink-0 rounded p-0.5 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 hover:text-foreground"
        >
          <Pencil className="size-3" strokeWidth={1.75} />
        </button>
      ) : null}
      {canDelete ? (
        <button
          type="button"
          onClick={onDelete}
          aria-label={ui.filters.deletePreset}
          className="shrink-0 rounded p-0.5 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 hover:text-danger"
        >
          <Trash2 className="size-3" strokeWidth={1.75} />
        </button>
      ) : null}
    </div>
  );
}
