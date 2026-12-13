import { useEffect, useMemo, useRef, useState } from 'react';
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

import { useDepartmentsList } from '../../../shared/api/departments-list.js';
import { useRoles } from '../../../shared/api/roles.js';
import { useActiveUsersList } from '../../../shared/api/users-list.js';
import { useReportShares, useUpdateReportShares } from '../api/reports-queries.js';

interface ReportShareDialogProps {
  reportId: string | null;
  reportTitle: string;
  onClose: () => void;
}

const KIND_LABELS: Record<ReportShareSubjectKind, string> = {
  all: ui.reports.dialogs.shareSubjectAll,
  role: ui.reports.dialogs.shareSubjectRole,
  department: ui.reports.dialogs.shareSubjectDepartment,
  user: ui.reports.dialogs.shareSubjectUser,
};

/**
 * Диалог управления доступом к отчёту (`report_shares`, #1466):
 * выбор конкретного субъекта (Вся компания / Роль / Подразделение / Сотрудник)
 * и уровня (`view`/`edit`) с напоминанием о Viewer-Scoped RLS.
 */
export function ReportShareDialog({ reportId, reportTitle, onClose }: ReportShareDialogProps) {
  if (reportId === null) return null;
  return (
    <ReportShareDialogInner
      key={reportId}
      reportId={reportId}
      reportTitle={reportTitle}
      onClose={onClose}
    />
  );
}

function ReportShareDialogInner({
  reportId,
  reportTitle,
  onClose,
}: {
  reportId: string;
  reportTitle: string;
  onClose: () => void;
}) {
  const sharesQuery = useReportShares(reportId);
  const saveMutation = useUpdateReportShares();
  const rolesQuery = useRoles();
  const departments = useDepartmentsList();
  const usersQuery = useActiveUsersList({ enabled: true });

  const [rules, setRules] = useState<ReportShareRule[]>([]);
  const [subjectKind, setSubjectKind] = useState<ReportShareSubjectKind>('all');
  const [subjectId, setSubjectId] = useState<string>('');
  const [level, setLevel] = useState<ReportShareLevel>('view');
  const initializedRef = useRef(false);

  // Однократно наполняем локальный список правил после первой загрузки, чтобы фоновый рефетч не затирал правки.
  useEffect(() => {
    if (initializedRef.current || !sharesQuery.data) return;
    initializedRef.current = true;
    setRules(
      sharesQuery.data.rules.map((r) => ({
        subjectKind: r.subjectKind,
        subjectId: r.subjectId,
        level: r.level,
        ...(r.subjectLabel ? { subjectLabel: r.subjectLabel } : {}),
      })),
    );
  }, [sharesQuery.data]);

  const subjectOptions = useMemo<{ id: string; label: string }[]>(() => {
    if (subjectKind === 'role') {
      return (rolesQuery.data ?? []).map((r) => ({ id: r.id, label: r.name }));
    }
    if (subjectKind === 'department') {
      return departments
        .filter((d) => d.isActive)
        .map((d) => ({ id: d.id, label: `${'\u00A0\u00A0'.repeat(d.depth)}${d.name}` }));
    }
    if (subjectKind === 'user') {
      return (usersQuery.data?.items ?? []).map((u) => ({ id: u.id, label: u.displayName }));
    }
    return [];
  }, [departments, rolesQuery.data, subjectKind, usersQuery.data?.items]);

  const labelLookup = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of rolesQuery.data ?? []) map.set(`role:${r.id}`, r.name);
    for (const d of departments) map.set(`department:${d.id}`, d.name);
    for (const u of usersQuery.data?.items ?? []) map.set(`user:${u.id}`, u.displayName);
    return map;
  }, [departments, rolesQuery.data, usersQuery.data?.items]);

  const canAdd = subjectKind === 'all' || subjectId.length > 0;

  const handleAddRule = () => {
    if (!canAdd) return;
    const nextSubjectId = subjectKind === 'all' ? null : subjectId;
    const pickedLabel =
      subjectKind === 'all'
        ? ui.reports.dialogs.shareSubjectAll
        : labelLookup.get(`${subjectKind}:${subjectId}`);
    setRules((prev) => {
      const idx = prev.findIndex(
        (r) => r.subjectKind === subjectKind && r.subjectId === nextSubjectId,
      );
      if (idx >= 0) return prev.map((r, i) => (i === idx ? { ...r, level } : r));
      return [
        ...prev,
        {
          subjectKind,
          subjectId: nextSubjectId,
          level,
          ...(pickedLabel ? { subjectLabel: pickedLabel } : {}),
        },
      ];
    });
    if (subjectKind !== 'all') setSubjectId('');
  };

  const handleSave = async () => {
    if (!reportId || sharesQuery.isPending || sharesQuery.isError) return;
    try {
      await saveMutation.mutateAsync({
        id: reportId,
        body: {
          rules: rules.map(({ subjectKind: sk, subjectId: sid, level: lv }) => ({
            subjectKind: sk,
            subjectId: sid,
            level: lv,
          })),
        },
      });
      toast.success(ui.reports.dialogs.shareSavedToast);
      onClose();
    } catch {
      toast.error(ui.reports.labels.saveErrorToast);
    }
  };

  const formatRuleLabel = (rule: ReportShareRule) => {
    if (rule.subjectKind === 'all') return KIND_LABELS.all;
    const resolved =
      rule.subjectLabel ??
      (rule.subjectId ? labelLookup.get(`${rule.subjectKind}:${rule.subjectId}`) : undefined);
    return resolved
      ? `${KIND_LABELS[rule.subjectKind]}: ${resolved}`
      : KIND_LABELS[rule.subjectKind];
  };

  const subjectPlaceholder =
    subjectKind === 'role'
      ? ui.reports.labels.shareSelectRole
      : subjectKind === 'department'
        ? ui.reports.labels.shareSelectDepartment
        : ui.reports.labels.shareSelectUser;

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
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

          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <Select
                value={subjectKind}
                onValueChange={(v) => {
                  setSubjectKind(v as ReportShareSubjectKind);
                  setSubjectId('');
                }}
              >
                <SelectTrigger className="flex-1">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="all">{KIND_LABELS.all}</SelectItem>
                  <SelectItem value="role">{KIND_LABELS.role}</SelectItem>
                  <SelectItem value="department">{KIND_LABELS.department}</SelectItem>
                  <SelectItem value="user">{KIND_LABELS.user}</SelectItem>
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
                disabled={!canAdd || sharesQuery.isPending}
                aria-label={ui.reports.dialogs.shareAddRule}
                onClick={handleAddRule}
              >
                <Plus className="size-4" />
              </Button>
            </div>

            {subjectKind !== 'all' ? (
              <Select value={subjectId} onValueChange={setSubjectId}>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder={subjectPlaceholder} />
                </SelectTrigger>
                <SelectContent position="popper" className="max-h-60">
                  {subjectOptions.map((opt) => (
                    <SelectItem key={opt.id} value={opt.id}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
          </div>

          {sharesQuery.isPending ? (
            <div className="h-14 animate-pulse rounded-lg bg-muted/60" />
          ) : rules.length === 0 ? (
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
                  <span className="min-w-0 truncate font-medium text-foreground">
                    {formatRuleLabel(rule)}
                  </span>
                  <div className="flex shrink-0 items-center gap-2">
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
          <Button
            type="button"
            disabled={sharesQuery.isPending || sharesQuery.isError || saveMutation.isPending}
            onClick={() => void handleSave()}
          >
            {ui.home.dashboard.save}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
