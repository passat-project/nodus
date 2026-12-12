import {
  Copy,
  CopyPlus,
  FileSpreadsheet,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Pencil,
  Plus,
  Printer,
  Redo2,
  Save,
  Share2,
  Star,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import { ui, type DashboardWidthMode, type ReportDetail } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { cn } from '@nodus/ui/lib/utils';

import { WIDGET_ICON_MAP } from '../../../shared/dashboard/index.js';

export interface PreviewOption {
  readonly id: string;
  readonly name: string;
}

interface ReportHeaderProps {
  report: ReportDetail;
  /** Активен ли сейчас режим редактирования полотна. */
  isEditing: boolean;
  canUndo?: boolean;
  canRedo?: boolean;
  saving?: boolean;
  /** Текущий режим ширины и флаг показа переключения на широких мониторах. */
  widthMode?: DashboardWidthMode;
  showWidthToggle?: boolean;
  onWidthModeChange?: (next: DashboardWidthMode) => void;
  onEnterEdit?: () => void;
  onAddWidget?: () => void;
  onUndo?: () => void;
  onRedo?: () => void;
  onCancelEdit?: () => void;
  onSaveEdit?: () => void;
  onToggleFavorite: () => void;
  onShare: () => void;
  onDuplicate: () => void;
  onCopyToMyReports?: () => void;
  onExportExcel?: () => void;
  onPrint?: () => void;
  onUseTemplate?: () => void;
  onRename: () => void;
  onDelete: () => void;
}

/**
 * Единая чистая шапка открытого отчёта (`h-14` на одной горизонтальной линии с шапкой дерева, #1466):
 * - в просмотре — звёздочка, адаптивные «Поделиться» и «Настроить», второстепенное в `...`;
 * - в редактировании — кнопки редактора (`+ Добавить виджет`, ширина, Undo/Redo, Отмена, Сохранить)
 *   занимают ТО ЖЕ МЕСТО в шапке `h-14`, чтобы интерфейс под ней не прыгал вниз/вверх (`Δy = 0px`).
 */
export function ReportHeader({
  report,
  isEditing,
  canUndo = false,
  canRedo = false,
  saving = false,
  widthMode = 'standard',
  showWidthToggle = false,
  onWidthModeChange,
  onEnterEdit,
  onAddWidget,
  onUndo,
  onRedo,
  onCancelEdit,
  onSaveEdit,
  onToggleFavorite,
  onShare,
  onDuplicate,
  onCopyToMyReports,
  onExportExcel,
  onPrint,
  onUseTemplate,
  onRename,
  onDelete,
}: ReportHeaderProps) {
  const Icon = WIDGET_ICON_MAP[report.icon] ?? WIDGET_ICON_MAP.chart;

  return (
    <header className="@container flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border bg-card px-4 print:border-b-0">
      <div className="flex min-w-0 flex-1 items-center gap-2.5 overflow-hidden">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted/50 text-primary">
          <Icon className="size-4" strokeWidth={1.75} />
        </span>
        <div className="min-w-0 flex-1 overflow-hidden">
          <h1
            title={report.title}
            className="truncate text-sm leading-normal font-semibold text-foreground"
          >
            {report.title}
          </h1>
          {report.description ? (
            <p title={report.description} className="truncate text-xs text-muted-foreground">
              {report.description}
            </p>
          ) : null}
        </div>
      </div>

      {isEditing ? (
        <div className="flex shrink-0 items-center gap-1 print:hidden">
          {onAddWidget ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              title={ui.home.dashboard.addWidget}
              aria-label={ui.home.dashboard.addWidget}
              onClick={onAddWidget}
              className="gap-1.5"
            >
              <Plus className="size-4 shrink-0" />
              <span className="optical-center hidden @min-[700px]:inline">
                {ui.home.dashboard.addWidget}
              </span>
            </Button>
          ) : null}

          {showWidthToggle && onWidthModeChange ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              title={
                widthMode === 'full' ? ui.reports.header.widthStandard : ui.reports.header.widthFull
              }
              aria-label={
                widthMode === 'full' ? ui.reports.header.widthStandard : ui.reports.header.widthFull
              }
              onClick={() => onWidthModeChange(widthMode === 'full' ? 'standard' : 'full')}
            >
              {widthMode === 'full' ? (
                <Minimize2 className="size-4" />
              ) : (
                <Maximize2 className="size-4" />
              )}
            </Button>
          ) : null}

          {onUndo ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              disabled={!canUndo}
              title={ui.home.dashboard.undo}
              aria-label={ui.home.dashboard.undo}
              onClick={onUndo}
            >
              <Undo2 className="size-4" />
            </Button>
          ) : null}

          {onRedo ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              disabled={!canRedo}
              title={ui.home.dashboard.redo}
              aria-label={ui.home.dashboard.redo}
              onClick={onRedo}
            >
              <Redo2 className="size-4" />
            </Button>
          ) : null}

          {onCancelEdit ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              title={ui.home.dashboard.cancel}
              aria-label={ui.home.dashboard.cancel}
              onClick={onCancelEdit}
              className="gap-1.5"
            >
              <X className="size-4 shrink-0" />
              <span className="optical-center hidden @min-[620px]:inline">
                {ui.home.dashboard.cancel}
              </span>
            </Button>
          ) : null}

          {onSaveEdit ? (
            <Button
              type="button"
              size="sm"
              disabled={saving}
              onClick={onSaveEdit}
              className="gap-1.5"
            >
              <Save className="size-4 shrink-0" />
              <span className="optical-center">
                {saving ? ui.home.dashboard.saving : ui.home.dashboard.save}
              </span>
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="flex shrink-0 items-center gap-1 print:hidden">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            title={report.isFavorite ? ui.reports.tree.removeFavorite : ui.reports.tree.addFavorite}
            aria-label={
              report.isFavorite ? ui.reports.tree.removeFavorite : ui.reports.tree.addFavorite
            }
            onClick={onToggleFavorite}
          >
            <Star className={cn('size-4', report.isFavorite && 'fill-warning text-warning')} />
          </Button>

          {report.section === 'templates' && onUseTemplate ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              title={ui.reports.tree.useTemplate}
              aria-label={ui.reports.tree.useTemplate}
              onClick={onUseTemplate}
              className="gap-1.5"
            >
              <CopyPlus className="size-4 shrink-0" />
              <span className="optical-center hidden @min-[700px]:inline">
                {ui.reports.tree.useTemplate}
              </span>
            </Button>
          ) : null}

          {report.canShare ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              title={ui.reports.tree.share}
              aria-label={ui.reports.tree.share}
              onClick={onShare}
              className="gap-1.5"
            >
              <Share2 className="size-4 shrink-0" />
              <span className="optical-center hidden @min-[780px]:inline">
                {ui.reports.tree.share}
              </span>
            </Button>
          ) : null}

          {report.canEdit && onEnterEdit ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              title={ui.home.dashboard.editButton}
              aria-label={ui.home.dashboard.editButton}
              onClick={onEnterEdit}
              className="gap-1.5"
            >
              <Pencil className="size-4 shrink-0" />
              <span className="optical-center hidden @min-[640px]:inline">
                {ui.home.dashboard.editButton}
              </span>
            </Button>
          ) : null}

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                title={ui.reports.aria.reportMenu}
                aria-label={ui.reports.aria.reportMenu}
              >
                <MoreHorizontal className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              {onCopyToMyReports ? (
                <DropdownMenuItem onSelect={onCopyToMyReports}>
                  <CopyPlus className="mr-2 size-4" />
                  {ui.reports.tree.copyToMyReports}
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem onSelect={onDuplicate}>
                  <Copy className="mr-2 size-4" />
                  {ui.reports.tree.duplicate}
                </DropdownMenuItem>
              )}

              {onExportExcel || onPrint ? <DropdownMenuSeparator /> : null}
              {onExportExcel ? (
                <DropdownMenuItem onSelect={onExportExcel}>
                  <FileSpreadsheet className="mr-2 size-4" />
                  {ui.reports.header.exportExcel}
                </DropdownMenuItem>
              ) : null}
              {onPrint ? (
                <DropdownMenuItem onSelect={onPrint}>
                  <Printer className="mr-2 size-4" />
                  {ui.reports.header.print}
                </DropdownMenuItem>
              ) : null}

              {showWidthToggle && onWidthModeChange ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onSelect={() => onWidthModeChange(widthMode === 'full' ? 'standard' : 'full')}
                  >
                    {widthMode === 'full' ? (
                      <Minimize2 className="mr-2 size-4" />
                    ) : (
                      <Maximize2 className="mr-2 size-4" />
                    )}
                    {widthMode === 'full'
                      ? ui.reports.header.widthStandard
                      : ui.reports.header.widthFull}
                  </DropdownMenuItem>
                </>
              ) : null}

              {report.canEdit || report.canDelete ? <DropdownMenuSeparator /> : null}
              {report.canEdit ? (
                <DropdownMenuItem onSelect={onRename}>
                  <Pencil className="mr-2 size-4" />
                  {ui.reports.tree.rename}
                </DropdownMenuItem>
              ) : null}
              {report.canDelete ? (
                <DropdownMenuItem onSelect={onDelete} className="text-danger focus:text-danger">
                  <Trash2 className="mr-2 size-4" />
                  {ui.reports.tree.delete}
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
    </header>
  );
}
