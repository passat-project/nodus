import {
  CopyPlus,
  FileSpreadsheet,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Pencil,
  Printer,
} from 'lucide-react';
import { ui, type DashboardWidthMode } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';

/** Правая группа действий режима просмотра: кнопка редактирования и меню `...` (копировать, Excel, печать, ширина). */
export function ToolbarViewActions({
  canEdit,
  hasMoreMenu,
  copyPending,
  exportPending = false,
  showWidthToggle,
  widthMode,
  onEnterEdit,
  onCopyToMyReports,
  onExportExcel,
  onPrint,
  onWidthModeChange,
}: {
  canEdit: boolean;
  hasMoreMenu: boolean;
  copyPending: boolean;
  exportPending?: boolean;
  showWidthToggle: boolean;
  widthMode: DashboardWidthMode;
  onEnterEdit: () => void;
  onCopyToMyReports?: () => void;
  onExportExcel?: () => void;
  onPrint?: () => void;
  onWidthModeChange: (next: DashboardWidthMode) => void;
}) {
  return (
    <div className="flex items-center gap-1">
      {canEdit ? (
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
          <span className="optical-center hidden @min-[560px]:inline">
            {ui.home.dashboard.editButton}
          </span>
        </Button>
      ) : null}
      {hasMoreMenu ? (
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
              <DropdownMenuItem disabled={copyPending} onSelect={onCopyToMyReports}>
                <CopyPlus className="mr-2 size-4" />
                {ui.reports.tree.copyToMyReports}
              </DropdownMenuItem>
            ) : null}
            {onCopyToMyReports && (onExportExcel || onPrint) ? <DropdownMenuSeparator /> : null}
            {onExportExcel ? (
              <DropdownMenuItem disabled={exportPending} onSelect={onExportExcel}>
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
            {showWidthToggle ? (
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
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  );
}
