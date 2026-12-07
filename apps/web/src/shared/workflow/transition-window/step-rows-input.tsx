import { CalendarDays, Plus, X } from 'lucide-react';
import type { StepInputDescriptor } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { formatDate } from '../../lib/format.js';
import { DateTimePicker } from '../../ui/date-time-picker.js';
import { PeopleField } from '../../ui/people-field.js';

/** Строка поручения в окне (#463, режим «строки в окне»). */
export interface StepRow {
  title: string;
  assigneeId?: string;
  deadline?: string;
}

/** Новая строка: срок — значение шаблона (срок письма). */
export function emptyRow(descriptor: StepInputDescriptor): StepRow {
  const deadline = descriptor.rowDefaults?.deadline ?? undefined;
  return { title: '', ...(deadline ? { deadline } : {}) };
}

/**
 * Поручения строками прямо в окне резолюции (#463, «Расписать сразу»):
 * как на бумаге — «Иванову — то, Петрову — это». Строка — что сделать,
 * исполнитель, срок; «+ Поручение» добавляет строку, крестик убирает.
 * Пустые строки не отправляются.
 */
export function StepRowsInput({
  descriptor,
  rows,
  disabled,
  onChange,
}: {
  descriptor: StepInputDescriptor;
  rows: readonly StepRow[];
  disabled: boolean;
  onChange: (rows: StepRow[]) => void;
}) {
  const w = ui.automation.templates.step;
  const list = rows.length > 0 ? rows : [emptyRow(descriptor)];
  const set = (index: number, next: Partial<StepRow>) =>
    onChange(list.map((row, i) => (i === index ? { ...row, ...next } : row)));

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="text-xs text-muted-foreground">{w.rowsTitle}</span>
      {list.map((row, index) => (
        <div key={index} className="flex min-w-0 items-center gap-2">
          <input
            autoFocus={index === list.length - 1 && index > 0}
            value={row.title}
            maxLength={200}
            disabled={disabled}
            placeholder={w.rowsTitlePlaceholder}
            aria-label={`${w.rowsTitlePlaceholder} ${index + 1}`}
            onChange={(e) => set(index, { title: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && row.title.trim()) {
                e.preventDefault();
                onChange([...list, emptyRow(descriptor)]);
              }
            }}
            className="h-9 min-w-0 flex-1 rounded-lg border border-input bg-background px-2.5 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring"
          />
          <div className="w-44 shrink-0">
            <PeopleField
              selectedIds={row.assigneeId ? [row.assigneeId] : []}
              placeholder={ui.automation.templates.window.assignee}
              ariaLabel={`${ui.automation.templates.window.assignee} ${index + 1}`}
              disabled={disabled}
              onToggle={(id) => set(index, { assigneeId: id })}
            />
          </div>
          <DateTimePicker
            value={row.deadline ? new Date(row.deadline) : null}
            onChange={(date) => set(index, { deadline: date ? date.toISOString() : undefined })}
            ariaLabel={ui.tasks.deadline}
            clearLabel={ui.tasks.removeDeadline}
          >
            <button
              type="button"
              disabled={disabled}
              title={ui.tasks.deadline}
              className="flex h-9 w-24 shrink-0 items-center justify-center gap-1 rounded-lg border border-input font-mono text-label-sm text-muted-foreground tabular-nums hover:text-foreground"
            >
              {row.deadline ? formatDate(row.deadline) : <CalendarDays className="size-3.5" />}
            </button>
          </DateTimePicker>
          <button
            type="button"
            disabled={disabled || list.length === 1}
            onClick={() => onChange(list.filter((_, i) => i !== index))}
            aria-label={ui.common.remove}
            className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:invisible"
          >
            <X className="size-3.5" strokeWidth={1.75} />
          </button>
        </div>
      ))}
      <button
        type="button"
        disabled={disabled}
        onClick={() => onChange([...list, emptyRow(descriptor)])}
        className="flex h-8 items-center gap-1.5 self-start rounded-md px-1.5 text-sm text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <Plus className="size-3.5" strokeWidth={1.75} />
        {w.rowsAdd}
      </button>
    </div>
  );
}

/** Строки к отправке: только с названием. */
export function filledRows(rows: readonly StepRow[] | undefined): StepRow[] {
  return (rows ?? [])
    .map((row) => ({ ...row, title: row.title.trim() }))
    .filter((row) => row.title.length > 0);
}
