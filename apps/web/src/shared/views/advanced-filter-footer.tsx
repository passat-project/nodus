import { filtersStrings, listsStrings } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { DialogFooter } from '@nodus/ui/components/dialog';

/**
 * Футер модального окна «Расширенный фильтр» (#1319, #1744):
 * сброс, выгрузка CSV, «Применить для всех» (только в журнале компании),
 * сохранение и применение условий. Вынесен для соблюдения лимита I5.
 */
export function AdvancedFilterFooter({
  onReset,
  onExportCsv,
  onOpenApplyForAll,
  canUpdateExisting,
  canSave,
  onSave,
  onApply,
}: {
  onReset: () => void;
  onExportCsv?: () => void;
  onOpenApplyForAll?: () => void;
  canUpdateExisting: boolean;
  canSave: boolean;
  onSave: (asNew: boolean) => void;
  onApply: () => void;
}) {
  const s = filtersStrings.advanced;
  const p = filtersStrings.panel;

  return (
    <DialogFooter className="flex shrink-0 flex-row items-center justify-between border-t border-border px-5 py-3">
      <div className="flex items-center gap-2">
        <Button type="button" variant="ghost" onClick={onReset}>
          {p.resetAll}
        </Button>
        {onExportCsv ? (
          <Button type="button" variant="ghost" onClick={onExportCsv}>
            {listsStrings.panel.exportCsv}
          </Button>
        ) : null}
      </div>
      <div className="flex items-center gap-2">
        {onOpenApplyForAll ? (
          <Button
            type="button"
            variant="ghost"
            className="text-muted-foreground hover:text-foreground"
            onClick={onOpenApplyForAll}
          >
            {p.applyForAllBtn}
          </Button>
        ) : null}
        {canUpdateExisting ? (
          <Button type="button" variant="ghost" disabled={!canSave} onClick={() => onSave(false)}>
            {s.save}
          </Button>
        ) : null}
        <Button type="button" variant="ghost" disabled={!canSave} onClick={() => onSave(true)}>
          {canUpdateExisting ? s.saveAsNew : s.save}
        </Button>
        <Button type="button" onClick={onApply}>
          {s.apply}
        </Button>
      </div>
    </DialogFooter>
  );
}
