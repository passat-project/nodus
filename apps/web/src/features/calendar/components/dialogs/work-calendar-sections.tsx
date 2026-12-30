import { ArrowLeftRight, Plus, Trash2 } from 'lucide-react';
import {
  ui,
  type WorkCalendarHolidayDraft,
  type WorkCalendarTransferDraft,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Checkbox } from '@nodus/ui/components/checkbox';
import { Input } from '@nodus/ui/components/input';
import { NodeLabel } from '@nodus/ui/components/node-label';

import { DateTimePicker } from '../../../../shared/ui/date-time-picker.js';
import { formatRuDateWithWeekday, isoToLocalDate, localDateToIso } from './work-calendar-draft.js';

const t = ui.calendar.workCalendar;

/** Секция «Переносы рабочих дней» (пары «нерабочий будний ⇄ рабочая суббота», #2061). */
export function WorkCalendarTransfersSection({
  canEdit,
  minDate,
  maxDate,
  transfers,
  onAdd,
  onUpdate,
  onRemove,
}: {
  canEdit: boolean;
  minDate: string;
  maxDate: string;
  transfers: readonly WorkCalendarTransferDraft[];
  onAdd: () => void;
  onUpdate: (id: string, patch: Partial<WorkCalendarTransferDraft>) => void;
  onRemove: (id: string) => void;
}) {
  return (
    <section className="flex flex-col gap-2.5" data-wc-transfers-section>
      <div className="flex items-center justify-between gap-2">
        <NodeLabel label={t.transfersTitle} />
        {canEdit ? (
          <Button type="button" variant="ghost" onClick={onAdd} data-wc-add-transfer>
            <Plus data-icon="inline-start" />
            <span>{t.addTransfer}</span>
          </Button>
        ) : null}
      </div>

      {transfers.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border px-3 py-3 text-center text-xs text-muted-foreground">
          {t.transfersEmpty}
        </p>
      ) : (
        <div className="flex flex-col gap-1.5">
          {canEdit ? (
            <div className="grid grid-cols-[10rem_1.5rem_10rem_minmax(0,1fr)_2rem] items-center gap-2 px-0.5 text-label-xs font-medium text-muted-foreground">
              <span>{t.transferOffLabel}</span>
              <span />
              <span>{t.transferWorkLabel}</span>
              <span>{t.transferCommentPlaceholder}</span>
              <span />
            </div>
          ) : null}
          {transfers.map((row) =>
            canEdit ? (
              <div
                key={row.id}
                className="grid grid-cols-[10rem_1.5rem_10rem_minmax(0,1fr)_2rem] items-center gap-2"
                data-wc-transfer-row
              >
                <DateTimePicker
                  value={isoToLocalDate(row.offDate)}
                  onChange={(dt) => onUpdate(row.id, { offDate: localDateToIso(dt) })}
                  ariaLabel={t.transferOffLabel}
                  placeholder={t.datePlaceholder}
                  withTime={false}
                  format="full"
                  minDate={minDate}
                  maxDate={maxDate}
                  showQuickOptions={false}
                />
                <span className="flex items-center justify-center text-muted-foreground">
                  <ArrowLeftRight className="size-[0.8rem]" />
                </span>
                <DateTimePicker
                  value={isoToLocalDate(row.workDate)}
                  onChange={(dt) => onUpdate(row.id, { workDate: localDateToIso(dt) })}
                  ariaLabel={t.transferWorkLabel}
                  placeholder={t.datePlaceholder}
                  withTime={false}
                  format="full"
                  minDate={minDate}
                  maxDate={maxDate}
                  showQuickOptions={false}
                />
                <Input
                  value={row.name}
                  maxLength={120}
                  placeholder={t.transferCommentPlaceholder}
                  onChange={(e) => onUpdate(row.id, { name: e.target.value })}
                  className="h-8 shrink-0 text-sm"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t.removeRow}
                  onClick={() => onRemove(row.id)}
                  className="text-muted-foreground hover:text-danger"
                >
                  <Trash2 className="size-4" />
                </Button>
              </div>
            ) : (
              <div
                key={row.id}
                className="flex flex-wrap items-center gap-2 rounded-lg border border-border/70 bg-card px-3 py-2 text-sm"
              >
                {row.offDate ? (
                  <span className="font-mono text-xs font-semibold text-danger tabular-nums">
                    {formatRuDateWithWeekday(row.offDate)}
                  </span>
                ) : null}
                {row.offDate && row.workDate ? (
                  <ArrowLeftRight className="size-[0.8rem] text-muted-foreground" />
                ) : null}
                {row.workDate ? (
                  <span className="font-mono text-xs font-semibold text-primary tabular-nums">
                    {formatRuDateWithWeekday(row.workDate)}
                  </span>
                ) : null}
                {row.name ? (
                  <span className="min-w-0 flex-1 text-muted-foreground">{row.name}</span>
                ) : null}
              </div>
            ),
          )}
        </div>
      )}
    </section>
  );
}

/** Секция «Праздничные и дополнительные выходные» с флажком «Каждый год» (#2061). */
export function WorkCalendarHolidaysSection({
  canEdit,
  minDate,
  maxDate,
  holidays,
  onAdd,
  onUpdate,
  onRemove,
}: {
  canEdit: boolean;
  minDate: string;
  maxDate: string;
  holidays: readonly WorkCalendarHolidayDraft[];
  onAdd: () => void;
  onUpdate: (id: string, patch: Partial<WorkCalendarHolidayDraft>) => void;
  onRemove: (id: string) => void;
}) {
  return (
    <section className="flex flex-col gap-2.5" data-wc-holidays-section>
      <div className="flex items-center justify-between gap-2">
        <NodeLabel label={t.holidaysTitle} />
        {canEdit ? (
          <Button type="button" variant="ghost" onClick={onAdd} data-wc-add-holiday>
            <Plus data-icon="inline-start" />
            <span>{t.addHoliday}</span>
          </Button>
        ) : null}
      </div>

      {holidays.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border px-3 py-3 text-center text-xs text-muted-foreground">
          {t.holidaysEmpty}
        </p>
      ) : (
        <div className="flex flex-col gap-1.5">
          {holidays.map((row) =>
            canEdit ? (
              <div
                key={row.id}
                className="grid grid-cols-[10rem_minmax(0,1fr)_7.5rem_2rem] items-center gap-2"
                data-wc-holiday-row
              >
                <DateTimePicker
                  value={isoToLocalDate(row.date)}
                  onChange={(dt) => onUpdate(row.id, { date: localDateToIso(dt) })}
                  ariaLabel={t.datePlaceholder}
                  placeholder={t.datePlaceholder}
                  withTime={false}
                  format="full"
                  minDate={minDate}
                  maxDate={maxDate}
                  showQuickOptions={false}
                />
                <Input
                  value={row.name}
                  maxLength={120}
                  placeholder={t.holidayNamePlaceholder}
                  onChange={(e) => onUpdate(row.id, { name: e.target.value })}
                  className="h-8 shrink-0 text-sm"
                />
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground select-none hover:text-foreground">
                  <Checkbox
                    checked={row.recurring}
                    onCheckedChange={(checked) => onUpdate(row.id, { recurring: checked === true })}
                  />
                  <span className="whitespace-nowrap">{t.recurringLabel}</span>
                </label>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t.removeRow}
                  onClick={() => onRemove(row.id)}
                  className="text-muted-foreground hover:text-danger"
                >
                  <Trash2 className="size-4" />
                </Button>
              </div>
            ) : (
              <div
                key={row.id}
                className="flex items-center justify-between gap-3 rounded-lg border border-border/70 bg-card px-3 py-2 text-sm"
              >
                <span className="font-mono text-xs font-semibold text-danger tabular-nums">
                  {formatRuDateWithWeekday(row.date)}
                </span>
                <span className="min-w-0 flex-1 text-foreground">{row.name || t.dayOffBadge}</span>
                {row.recurring ? (
                  <span className="shrink-0 text-xs text-muted-foreground">{t.recurringBadge}</span>
                ) : null}
              </div>
            ),
          )}
        </div>
      )}
    </section>
  );
}
