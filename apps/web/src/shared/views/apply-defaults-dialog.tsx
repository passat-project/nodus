import { useState } from 'react';
import { filtersStrings, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Checkbox } from '@nodus/ui/components/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';

/**
 * Диалог подтверждения команды Администратора «Применить для всех» (#1319, §4c).
 * Две предвыбранные галочки: закрепить фильтр по умолчанию всем (с перебитием старых
 * личных скрепок по эпохе) и раскатить текущий набор видимых полей панели.
 */
export function ApplyDefaultsForAllDialog({
  open,
  onOpenChange,
  includeColumnsActive,
  busy = false,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Закреплён ли за текущим фильтром свой набор колонок (`includeColumns === true`). */
  includeColumnsActive: boolean;
  busy?: boolean;
  onConfirm: (opts: { applyDefaultFilter: boolean; applyVisibleFields: boolean }) => void;
}) {
  const [applyDefaultFilter, setApplyDefaultFilter] = useState(true);
  const [applyVisibleFields, setApplyVisibleFields] = useState(true);
  const s = filtersStrings.applyForAll;
  const canSubmit = (applyDefaultFilter || applyVisibleFields) && !busy;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[26rem]" onInteractOutside={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{s.title}</DialogTitle>
          <DialogDescription>{s.description}</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3 py-1">
          <label className="flex cursor-pointer items-start gap-2.5 rounded-md p-1.5 hover:bg-accent/50">
            <Checkbox
              checked={applyDefaultFilter}
              onCheckedChange={(v) => setApplyDefaultFilter(v === true)}
              className="mt-0.5"
            />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium text-foreground">{s.applyDefaultFilter}</div>
              <div className="text-xs text-muted-foreground">{s.applyDefaultFilterHint}</div>
            </div>
          </label>

          <label className="flex cursor-pointer items-start gap-2.5 rounded-md p-1.5 hover:bg-accent/50">
            <Checkbox
              checked={applyVisibleFields}
              onCheckedChange={(v) => setApplyVisibleFields(v === true)}
              className="mt-0.5"
            />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium text-foreground">{s.applyVisibleFields}</div>
              <div className="text-xs text-muted-foreground">{s.applyVisibleFieldsHint}</div>
            </div>
          </label>

          {includeColumnsActive && applyDefaultFilter ? (
            <div className="rounded-md bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
              {s.columnsNotice}
            </div>
          ) : null}
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            {ui.common.cancel}
          </Button>
          <Button
            type="button"
            disabled={!canSubmit}
            onClick={() => onConfirm({ applyDefaultFilter, applyVisibleFields })}
          >
            {s.confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
