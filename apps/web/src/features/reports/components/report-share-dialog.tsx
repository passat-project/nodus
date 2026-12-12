import { useEffect, useState } from 'react';
import { Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  ui,
  type ReportShareLevel,
  type ReportShareRule,
  type ReportShareSubjectKind,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { useReportShares, useUpdateReportShares } from '../api/reports-queries.js';

interface ReportShareDialogProps {
  reportId: string | null;
  reportTitle: string;
  onClose: () => void;
}

/**
 * Диалог управления доступом к отчёту (`report_shares`, #1466):
 * правила (Вся компания / Роль / Подразделение / Сотрудник + Просмотр / Редактирование)
 * с явным напоминанием о Viewer-Scoped RLS данных.
 */
export function ReportShareDialog({ reportId, reportTitle, onClose }: ReportShareDialogProps) {
  const open = reportId !== null;
  const sharesQuery = useReportShares(reportId);
  const saveMutation = useUpdateReportShares(reportId ?? '');

  const [rules, setRules] = useState<ReportShareRule[]>([]);
  const [subjectKind, setSubjectKind] = useState<ReportShareSubjectKind>('all');
  const [level, setLevel] = useState<ReportShareLevel>('view');

  useEffect(() => {
    if (sharesQuery.data) {
      setRules(
        sharesQuery.data.rules.map((r) => ({
          subjectKind: r.subjectKind,
          subjectId: r.subjectId,
          level: r.level,
        })),
      );
    }
  }, [sharesQuery.data]);

  const handleAddRule = () => {
    const exists = rules.some((r) => r.subjectKind === subjectKind && r.subjectId === null);
    if (exists && subjectKind === 'all') {
      setRules((prev) => prev.map((r) => (r.subjectKind === 'all' ? { ...r, level } : r)));
      return;
    }
    setRules((prev) => [...prev, { subjectKind, subjectId: null, level }]);
  };

  const handleSave = async () => {
    if (!reportId) return;
    try {
      await saveMutation.mutateAsync({ rules });
      toast.success(ui.reports.dialogs.shareSavedToast);
      onClose();
    } catch {
      toast.error(ui.home.dashboard.saveError);
    }
  };

  const subjectLabel = (kind: ReportShareSubjectKind) => {
    switch (kind) {
      case 'all':
        return ui.reports.dialogs.shareSubjectAll;
      case 'role':
        return ui.reports.dialogs.shareSubjectRole;
      case 'department':
        return ui.reports.dialogs.shareSubjectDepartment;
      case 'user':
        return ui.reports.dialogs.shareSubjectUser;
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {ui.reports.dialogs.shareTitle}: {reportTitle}
          </DialogTitle>
          <DialogDescription>{ui.reports.dialogs.shareSubtitle}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/35 p-3 text-xs text-muted-foreground">
            <ShieldCheck className="mt-0.5 size-4 shrink-0 text-primary" />
            <span>{ui.reports.dialogs.rlsNotice}</span>
          </div>

          <div className="flex items-center gap-2">
            <Select
              value={subjectKind}
              onValueChange={(v) => setSubjectKind(v as ReportShareSubjectKind)}
            >
              <SelectTrigger className="flex-1">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                <SelectItem value="all">{ui.reports.dialogs.shareSubjectAll}</SelectItem>
                <SelectItem value="role">{ui.reports.dialogs.shareSubjectRole}</SelectItem>
                <SelectItem value="department">
                  {ui.reports.dialogs.shareSubjectDepartment}
                </SelectItem>
                <SelectItem value="user">{ui.reports.dialogs.shareSubjectUser}</SelectItem>
              </SelectContent>
            </Select>
            <Select value={level} onValueChange={(v) => setLevel(v as ReportShareLevel)}>
              <SelectTrigger className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                <SelectItem value="view">{ui.reports.dialogs.shareLevelView}</SelectItem>
                <SelectItem value="edit">{ui.reports.dialogs.shareLevelEdit}</SelectItem>
              </SelectContent>
            </Select>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={ui.reports.dialogs.shareAddRule}
              onClick={handleAddRule}
            >
              <Plus className="size-4" />
            </Button>
          </div>

          {rules.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border p-3 text-center text-xs text-muted-foreground">
              {ui.reports.dialogs.shareEmpty}
            </p>
          ) : (
            <div className="space-y-1.5">
              {rules.map((rule, idx) => (
                <div
                  key={`${rule.subjectKind}-${rule.subjectId ?? idx}`}
                  className="flex items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs"
                >
                  <span className="font-medium text-foreground">
                    {subjectLabel(rule.subjectKind)}
                  </span>
                  <div className="flex items-center gap-2">
                    <Select
                      value={rule.level}
                      onValueChange={(v) =>
                        setRules((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, level: v as ReportShareLevel } : item,
                          ),
                        )
                      }
                    >
                      <SelectTrigger className="h-7 w-36 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent position="popper">
                        <SelectItem value="view">{ui.reports.dialogs.shareLevelView}</SelectItem>
                        <SelectItem value="edit">{ui.reports.dialogs.shareLevelEdit}</SelectItem>
                      </SelectContent>
                    </Select>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={ui.reports.aria.removeRule}
                      onClick={() => setRules((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            {ui.home.dashboard.cancel}
          </Button>
          <Button type="button" disabled={saveMutation.isPending} onClick={() => void handleSave()}>
            {ui.home.dashboard.save}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
