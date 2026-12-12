import { Copy, MoreHorizontal, Pencil, Share2, Sparkles, Star, Trash2 } from 'lucide-react';
import { ui, type ReportDetail } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { cn } from '@nodus/ui/lib/utils';

import { WIDGET_ICON_MAP } from '../../../shared/dashboard/index.js';

export interface PreviewOption {
  readonly id: string;
  readonly name: string;
}

interface ReportHeaderProps {
  report: ReportDetail;
  onToggleFavorite: () => void;
  onShare: () => void;
  onDuplicate: () => void;
  onUseTemplate?: () => void;
  onRename: () => void;
  onDelete: () => void;
}

/**
 * Шапка открытого отчёта (`h-14` на одной горизонтальной линии с шапкой дерева):
 * иконка, название, описание, бейджи рамки и действия без наезда на узких экранах.
 */
export function ReportHeader({
  report,
  onToggleFavorite,
  onShare,
  onDuplicate,
  onUseTemplate,
  onRename,
  onDelete,
}: ReportHeaderProps) {
  const Icon = WIDGET_ICON_MAP[report.icon] ?? WIDGET_ICON_MAP.chart;

  return (
    <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border bg-card px-4 print:border-b-0">
      <div className="flex min-w-0 flex-1 items-center gap-2.5 overflow-hidden">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted/50 text-primary">
          <Icon className="size-4" strokeWidth={1.75} />
        </span>
        <div className="min-w-0 flex-1 overflow-hidden">
          <div className="flex min-w-0 items-center gap-2">
            <h1 className="truncate leading-normal text-sm font-semibold text-foreground">
              {report.title}
            </h1>
            <NodeChip tone="muted" className="shrink-0">
              {ui.reports.tree.scopeBadges[report.scopeKind]}
            </NodeChip>
            {report.isSystem ? (
              <NodeChip tone="active" className="shrink-0">
                {ui.reports.tree.systemBadge}
              </NodeChip>
            ) : null}
          </div>
          {report.description ? (
            <p className="truncate text-xs text-muted-foreground">{report.description}</p>
          ) : null}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5 print:hidden">
        {report.section === 'templates' && onUseTemplate ? (
          <Button type="button" size="sm" onClick={onUseTemplate}>
            <Sparkles className="mr-1.5 size-4" />
            <span className="optical-center">{ui.reports.tree.useTemplate}</span>
          </Button>
        ) : null}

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

        {report.canShare ? (
          <Button type="button" variant="ghost" size="sm" onClick={onShare}>
            <Share2 className="mr-1.5 size-4" />
            <span className="optical-center">{ui.reports.tree.share}</span>
          </Button>
        ) : null}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={ui.reports.aria.reportMenu}
            >
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={onDuplicate}>
              <Copy className="mr-2 size-4" />
              {ui.reports.tree.duplicate}
            </DropdownMenuItem>
            {report.canEdit ? (
              <DropdownMenuItem onSelect={onRename}>
                <Pencil className="mr-2 size-4" />
                {ui.reports.tree.rename}
              </DropdownMenuItem>
            ) : null}
            {report.canDelete ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={onDelete} className="text-danger focus:text-danger">
                  <Trash2 className="mr-2 size-4" />
                  {ui.reports.tree.delete}
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}
