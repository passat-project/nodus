import { Trash2 } from 'lucide-react';
import { ui, type ReportShareLevel, type ReportShareRule } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

/** Список правил доступа отчёта с состояниями загрузки, ошибки и пустого списка. */
export function ReportShareRulesList({
  rules,
  isPending,
  isError,
  onRetry,
  formatRuleLabel,
  onChangeLevel,
  onRemoveRule,
}: {
  rules: readonly ReportShareRule[];
  isPending: boolean;
  isError: boolean;
  onRetry: () => void;
  formatRuleLabel: (rule: ReportShareRule) => string;
  onChangeLevel: (index: number, level: ReportShareLevel) => void;
  onRemoveRule: (index: number) => void;
}) {
  if (isPending) {
    return <div className="h-14 animate-pulse rounded-lg bg-muted/60" />;
  }
  if (isError) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-lg border border-danger/30 bg-danger/5 px-3 py-2.5 text-xs text-foreground">
        <span>{ui.reports.dialogs.shareLoadError}</span>
        <Button type="button" variant="ghost" size="sm" onClick={onRetry}>
          {ui.home.dashboard.retry}
        </Button>
      </div>
    );
  }
  if (rules.length === 0) {
    return (
      <p className="rounded-lg border border-dashed border-border p-3 text-center text-xs text-muted-foreground">
        {ui.reports.dialogs.shareEmpty}
      </p>
    );
  }
  return (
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
              onValueChange={(v) => onChangeLevel(idx, v as ReportShareLevel)}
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
              onClick={() => onRemoveRule(idx)}
            >
              <Trash2 className="size-4" />
            </Button>
          </div>
        </div>
      ))}
    </div>
  );
}
