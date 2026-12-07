import type { CounterpartyRef } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Switch } from '@nodus/ui/components/switch';

import { projectsAvailable } from '../../../../shared/api/projects-available.js';
import { CounterpartyCombobox } from '../../../../shared/counterparties/counterparty-combobox.js';
import { ProjectPicker } from '../../../../shared/ui/project-picker.js';
import { DateInput } from '../registration/date-input.js';

const t = ui.letters.outgoing;
const fieldLabels = ui.letters.createForm.fields;

/** Состояние фильтров боковой панели выбора входящего письма «В ответ на» (#464). */
export interface ReplyPickerFiltersState {
  onlyUnanswered: boolean;
  counterparty: CounterpartyRef | null;
  projectId: string | null;
  regDateFrom: string | null;
  regDateTo: string | null;
}

/** Считает количество активных фильтров для бейджа на иконке воронки. */
export function countReplyPickerFilters(state: ReplyPickerFiltersState): number {
  let count = 0;
  if (state.onlyUnanswered) count += 1;
  if (state.counterparty) count += 1;
  if (state.projectId) count += 1;
  if (state.regDateFrom || state.regDateTo) count += 1;
  return count;
}

/**
 * Раскрывающийся блок системных фильтров под строкой поиска в панели выбора
 * входящего письма (#464): «Только без ответа», корреспондент, проект и период
 * даты регистрации.
 */
export function OutgoingReplyFilters({
  value,
  resetEpoch,
  onChange,
  onReset,
}: {
  value: ReplyPickerFiltersState;
  /** Счётчик сбросов — сбрасывает внутренний текстовый буфер `DateInput`. */
  resetEpoch: number;
  onChange: (patch: Partial<ReplyPickerFiltersState>) => void;
  onReset: () => void;
}) {
  const activeCount = countReplyPickerFilters(value);
  const showProject = projectsAvailable('letters');

  return (
    <div className="flex shrink-0 flex-col gap-3 rounded-lg border border-border bg-muted/30 p-3 animate-in fade-in-0 slide-in-from-top-1 duration-150">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">{t.replyPickerFilters}</span>
        {activeCount > 0 ? (
          <button
            type="button"
            onClick={onReset}
            className="text-xs font-medium text-primary transition-colors hover:text-primary/80"
          >
            {t.replyPickerResetFilters}
          </button>
        ) : null}
      </div>

      <label className="flex cursor-pointer items-center justify-between gap-3 rounded-md border border-border/70 bg-background/80 px-2.5 py-1.5">
        <span className="text-xs font-medium text-foreground">{t.replyPickerOnlyUnanswered}</span>
        <Switch
          checked={value.onlyUnanswered}
          onCheckedChange={(checked) => onChange({ onlyUnanswered: checked })}
        />
      </label>

      <div className="flex flex-col gap-1">
        <span className="text-xs font-medium text-muted-foreground">
          {fieldLabels.counterparty}
        </span>
        <CounterpartyCombobox
          ariaLabel={fieldLabels.counterparty}
          value={value.counterparty}
          openOnFocus={false}
          onChange={(counterparty) => onChange({ counterparty })}
        />
      </div>

      {showProject ? (
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted-foreground">{fieldLabels.project}</span>
          <ProjectPicker
            ariaLabel={fieldLabels.project}
            value={value.projectId ?? undefined}
            onChange={(projectId) => onChange({ projectId: projectId ?? null })}
          />
        </div>
      ) : null}

      <div className="flex flex-col gap-1">
        <span className="text-xs font-medium text-muted-foreground">{t.replyPickerRegDate}</span>
        <div key={resetEpoch} className="grid grid-cols-2 gap-2">
          <DateInput
            ariaLabel={`${t.replyPickerRegDate}: ${t.replyPickerDateFrom}`}
            placeholder={t.replyPickerDateFrom}
            value={value.regDateFrom}
            onChange={(regDateFrom) => onChange({ regDateFrom })}
          />
          <DateInput
            ariaLabel={`${t.replyPickerRegDate}: ${t.replyPickerDateTo}`}
            placeholder={t.replyPickerDateTo}
            value={value.regDateTo}
            onChange={(regDateTo) => onChange({ regDateTo })}
          />
        </div>
      </div>
    </div>
  );
}
