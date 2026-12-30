import { AlertTriangle } from 'lucide-react';
import { ui, type ReportFolder, type ReportSummary } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';

import { useReportUsage } from '../api/reports-queries.js';

interface DeleteReportDialogProps {
  report: ReportSummary | null;
  pending: boolean;
  onClose: () => void;
  onConfirm: (report: ReportSummary) => void;
}

/**
 * Диалог подтверждения удаления отчёта или шаблона (#1466):
 * для шаблонов запрашивает `GET /reports/:id/usage` и показывает жёлтое предупреждение
 * со списком типов проектов, где этот шаблон закреплён (вердикт В7).
 */
export function DeleteReportDialog({
  report,
  pending,
  onClose,
  onConfirm,
}: DeleteReportDialogProps) {
  const isTemplate = report?.section === 'templates';
  const usageQuery = useReportUsage(isTemplate && report ? report.id : null);
  const usedTypes = usageQuery.data?.projectTypes ?? [];
  const waitingForUsage = Boolean(isTemplate && usageQuery.isPending);
  // Fail-closed: без подтверждения привязок шаблона к типам проектов удаление блокируется (#2040).
  const usageLoadError = Boolean(isTemplate && usageQuery.isError);

  return (
    <Dialog open={report !== null} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{ui.reports.dialogs.deleteReportTitle}</DialogTitle>
          <DialogDescription>
            {report ? `«${report.title}» — ${ui.reports.dialogs.deleteReportBody}` : ''}
          </DialogDescription>
        </DialogHeader>

        {waitingForUsage ? (
          <div className="h-12 animate-pulse rounded-lg bg-muted/60" />
        ) : isTemplate && usageQuery.isError ? (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs">
            <div className="flex items-center gap-1.5 text-foreground">
              <AlertTriangle className="size-4 shrink-0 text-warning" />
              <span>{ui.reports.dialogs.deleteUsageLoadError}</span>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void usageQuery.refetch()}
            >
              {ui.home.dashboard.retry}
            </Button>
          </div>
        ) : usedTypes.length > 0 ? (
          <div className="space-y-1.5 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs">
            <div className="flex items-center gap-1.5 font-semibold text-warning">
              <AlertTriangle className="size-4 shrink-0" />
              <span>{ui.reports.dialogs.deleteTemplateUsageWarning}</span>
            </div>
            <ul className="list-disc pl-5 text-foreground">
              {usedTypes.map((pt) => (
                <li key={pt.id}>{pt.name}</li>
              ))}
            </ul>
            <p className="text-muted-foreground">{ui.reports.dialogs.deleteTemplateUsageHint}</p>
          </div>
        ) : null}

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            {ui.home.dashboard.cancel}
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={pending || !report || waitingForUsage || usageLoadError}
            onClick={() => report && onConfirm(report)}
          >
            {ui.reports.tree.delete}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface DeleteFolderDialogProps {
  folder: ReportFolder | null;
  pending: boolean;
  onClose: () => void;
  onConfirm: (folder: ReportFolder) => void;
}

/** Диалог удаления папки отчётов (перенос вложенных отчётов и подпапок на уровень выше). */
export function DeleteFolderDialog({
  folder,
  pending,
  onClose,
  onConfirm,
}: DeleteFolderDialogProps) {
  return (
    <Dialog open={folder !== null} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{ui.reports.dialogs.deleteFolderTitle}</DialogTitle>
          <DialogDescription>
            {folder ? `«${folder.name}»: ${ui.reports.dialogs.deleteFolderBody}` : ''}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            {ui.home.dashboard.cancel}
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={pending || !folder}
            onClick={() => folder && onConfirm(folder)}
          >
            {ui.reports.tree.delete}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
