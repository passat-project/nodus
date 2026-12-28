import { Lock, Maximize2, Minimize2, Plus, Redo2, Save, Undo2, X } from 'lucide-react';
import {
  ui,
  type DashboardWidthMode,
  type ProjectColor,
  type ReportDetail,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { WIDGET_ICON_MAP } from '../../../shared/dashboard/index.js';
import { ReportHeaderViewActions } from './report-header-actions.js';

export interface PreviewOption {
  readonly id: string;
  readonly name: string;
  /** Код проекта для пикера предпросмотра шаблонов (#1939). */
  readonly code?: string | null;
  /** Цвет иконки проекта для пикера предпросмотра шаблонов (#1939). */
  readonly color?: ProjectColor | null;
}

interface ReportHeaderProps {
  report: ReportDetail;
  /** Активен ли сейчас режим редактирования полотна. */
  isEditing: boolean;
  canUndo?: boolean;
  canRedo?: boolean;
  saving?: boolean;
  copyPending?: boolean;
  exportPending?: boolean;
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
  copyPending = false,
  exportPending = false,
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
  const isPrivatePersonal =
    report.section === 'personal' && !report.sharedWithMe && report.sharesCount === 0;

  return (
    <header className="@container flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border bg-card px-4 print:border-b-0">
      <div className="flex min-w-0 flex-1 items-center gap-2.5 overflow-hidden">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted/50 text-primary">
          <Icon className="size-4" strokeWidth={1.75} />
        </span>
        <div className="min-w-0 flex-1 overflow-hidden">
          <div className="flex min-w-0 items-center gap-2">
            <h1
              title={report.title}
              className="truncate text-sm leading-normal font-semibold text-foreground"
            >
              {report.title}
            </h1>
            {isPrivatePersonal ? (
              <span
                title={ui.reports.header.onlyYouTooltip}
                className="hidden h-6 shrink-0 items-center gap-1 rounded-full border border-border/80 bg-muted/50 px-2 text-xs font-medium text-muted-foreground @min-[540px]:inline-flex"
              >
                <Lock className="size-3 shrink-0" />
                <span className="optical-center whitespace-nowrap">
                  {ui.reports.header.onlyYouBadge}
                </span>
              </span>
            ) : null}
          </div>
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
        <ReportHeaderViewActions
          report={report}
          copyPending={copyPending}
          exportPending={exportPending}
          widthMode={widthMode}
          showWidthToggle={showWidthToggle}
          onWidthModeChange={onWidthModeChange}
          onEnterEdit={onEnterEdit}
          onToggleFavorite={onToggleFavorite}
          onShare={onShare}
          onDuplicate={onDuplicate}
          onCopyToMyReports={onCopyToMyReports}
          onExportExcel={onExportExcel}
          onPrint={onPrint}
          onUseTemplate={onUseTemplate}
          onRename={onRename}
          onDelete={onDelete}
        />
      )}
    </header>
  );
}
