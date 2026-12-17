import { Copy, MoreHorizontal, Settings2, Trash2 } from 'lucide-react';
import { ui } from '@nodus/contracts';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { cn } from '@nodus/ui/lib/utils';

/**
 * Тулбар действий виджета в режиме редактирования (#1201, #1466, #1538):
 * живёт в правой части шапки (не перекрывает заголовок и не обрезается по
 * `overflow-hidden`); на узких карточках (`< 180px`, например KPI `w = 2` при
 * открытом инспекторе на 1280px) сворачивается в единую кнопку меню `⋯`.
 */
export function WidgetFrameEditToolbar({
  widgetId,
  isSelected,
  onSelect,
  onDuplicate,
  onRemove,
}: {
  widgetId: string;
  isSelected: boolean;
  onSelect: (id: string) => void;
  onDuplicate: (id: string) => void;
  onRemove: (id: string) => void;
}) {
  const visibilityClass = isSelected
    ? 'opacity-100'
    : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100';

  return (
    <div
      className="flex shrink-0 items-center print:hidden"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      {/* На широких/средних карточках (≥ 180px) показываем все 3 кнопки в ряд в правой зоне шапки. */}
      <div
        className={cn(
          'hidden items-center gap-0.5 rounded-lg border border-border bg-card/95 p-0.5 transition-opacity @min-[180px]:flex',
          visibilityClass,
        )}
      >
        <button
          type="button"
          title={ui.home.dashboard.widgetConfigure}
          aria-label={ui.home.dashboard.widgetConfigure}
          onClick={() => onSelect(widgetId)}
          className="flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <Settings2 className="size-4" />
        </button>
        <button
          type="button"
          title={ui.home.dashboard.widgetDuplicate}
          aria-label={ui.home.dashboard.widgetDuplicate}
          onClick={() => onDuplicate(widgetId)}
          className="flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <Copy className="size-4" />
        </button>
        <button
          type="button"
          title={ui.home.dashboard.widgetDelete}
          aria-label={ui.home.dashboard.widgetDelete}
          onClick={() => onRemove(widgetId)}
          className="flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-danger-soft hover:text-danger"
        >
          <Trash2 className="size-4" />
        </button>
      </div>

      {/* На узких карточках (< 180px) одна кнопка «⋯» гарантирует 0 обрезанных иконок. */}
      <div className="flex @min-[180px]:hidden">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={ui.reports.aria.widgetActions}
              className={cn(
                'flex size-6 items-center justify-center rounded border border-border bg-card/95 text-muted-foreground transition-opacity hover:bg-accent hover:text-foreground data-[state=open]:opacity-100',
                visibilityClass,
              )}
            >
              <MoreHorizontal className="size-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-auto min-w-48">
            <DropdownMenuItem onSelect={() => onSelect(widgetId)}>
              <Settings2 className="mr-2 size-4" />
              {ui.home.dashboard.widgetConfigure}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onDuplicate(widgetId)}>
              <Copy className="mr-2 size-4" />
              {ui.home.dashboard.widgetDuplicate}
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => onRemove(widgetId)}
              className="text-danger focus:text-danger"
            >
              <Trash2 className="mr-2 size-4" />
              {ui.home.dashboard.widgetDelete}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}
