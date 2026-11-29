import type { Dispatch, SetStateAction } from 'react';
import {
  ABSENCE_COMMENT_MAX,
  ABSENCE_TYPES,
  ui,
  type AbsenceType,
  type UserListItem,
} from '@nodus/contracts';
import { Checkbox } from '@nodus/ui/components/checkbox';
import { Textarea } from '@nodus/ui/components/textarea';

import { FormFieldShell, type FormGridItem } from '../../../shared/forms/form-grid.js';
import { SEGMENTED_ACTIVE_TONAL, SegmentedControl } from '../../../shared/ui/segmented-control.js';
import { withType, type AbsenceFormState } from '../lib/absence-form.js';
import {
  DateField,
  TimeField,
  EmployeeField,
  StaticField,
  SubstituteField,
  TypeField,
} from './absence-dialog-fields.js';

const STATUS_OPTIONS = [
  { value: 'planned', label: ui.absences.planned },
  { value: 'confirmed', label: ui.absences.confirmed },
] as const;

/**
 * Поля окна отсутствия на общей сетке окон (#1097): сотрудник → причина (от
 * неё зависит набор полей — стоит сразу после сотрудника) → период → статус
 * (только трудовой отпуск: «по графику» или «оформлен») → заместитель →
 * комментарий. Подсказок под полями нет (канон форм).
 */
export function absenceFormItems({
  form,
  setForm,
  person,
  substitute,
  choices,
  types,
  dayCount,
  onPickEmployee,
}: {
  form: AbsenceFormState;
  setForm: Dispatch<SetStateAction<AbsenceFormState>>;
  person: UserListItem | null;
  substitute: UserListItem | null;
  choices: 'all' | readonly UserListItem[] | null;
  types: readonly AbsenceType[];
  /** Календарных дней в периоде; `null` — период открыт или задан неверно. */
  dayCount: number | null;
  onPickEmployee: (userId: string) => void;
}): FormGridItem[] {
  const meta = ABSENCE_TYPES[form.type];
  const patch = (next: Partial<AbsenceFormState>) => setForm((prev) => ({ ...prev, ...next }));
  const items: FormGridItem[] = [
    {
      id: 'employee',
      width: 'full',
      node: (
        <FormFieldShell label={ui.absences.fieldEmployee}>
          <EmployeeField
            value={form.userId}
            person={person}
            choices={choices}
            onChange={onPickEmployee}
          />
        </FormFieldShell>
      ),
    },
    {
      id: 'type',
      width: 'full',
      node: (
        <FormFieldShell label={ui.absences.fieldType}>
          <TypeField
            value={form.type}
            types={types}
            onChange={(type) => setForm((prev) => withType(prev, type))}
          />
        </FormFieldShell>
      ),
    },
    {
      id: 'from',
      width: 'half',
      node: (
        <FormFieldShell label={ui.absences.fieldFrom}>
          <DateField
            value={form.startDate}
            label={ui.absences.fieldFrom}
            onChange={(startDate) =>
              // Начало ушло за конец — конец следует за ним (однодневный период).
              setForm((prev) => ({
                ...prev,
                startDate,
                endDate: prev.endDate < startDate ? startDate : prev.endDate,
              }))
            }
          />
        </FormFieldShell>
      ),
    },
    {
      id: 'to',
      width: 'half',
      node: (
        <FormFieldShell
          label={ui.absences.fieldTo}
          notice={
            dayCount !== null ? (
              <span className="font-mono text-label-sm text-muted-foreground tabular-nums">
                {ui.absences.periodSummary(dayCount)}
              </span>
            ) : undefined
          }
        >
          {form.openEnd ? (
            <StaticField>
              <span className="truncate text-muted-foreground">{ui.absences.openEnded}</span>
            </StaticField>
          ) : (
            <DateField
              value={form.endDate}
              label={ui.absences.fieldTo}
              onChange={(endDate) => patch({ endDate })}
            />
          )}
        </FormFieldShell>
      ),
    },
  ];
  // Время — только для отсутствия в один день: «сегодня с 15:00 до 17:00».
  if (form.startDate === form.endDate && !form.openEnd) {
    items.push({
      id: 'time',
      width: 'full',
      node: (
        <FormFieldShell label={ui.absences.fieldTime}>
          <TimeField
            startTime={form.startTime}
            endTime={form.endTime}
            onChange={(next) => setForm((prev) => ({ ...prev, ...next }))}
          />
        </FormFieldShell>
      ),
    });
  }
  if (meta.openEnded) {
    items.push({
      id: 'open-end',
      width: 'full',
      node: (
        <label className="flex w-fit cursor-pointer items-center gap-2 text-sm">
          <Checkbox
            checked={form.openEnd}
            onCheckedChange={(checked) => patch({ openEnd: checked === true })}
          />
          {ui.absences.noEndDate}
        </label>
      ),
    });
  }
  if (meta.plannable) {
    items.push({
      id: 'status',
      width: 'half',
      node: (
        <FormFieldShell label={ui.absences.fieldStatus}>
          <SegmentedControl
            value={form.status}
            options={STATUS_OPTIONS}
            onChange={(status) => patch({ status })}
            ariaLabel={ui.absences.fieldStatus}
            activeClassName={SEGMENTED_ACTIVE_TONAL}
          />
        </FormFieldShell>
      ),
    });
  }
  items.push(
    {
      id: 'substitute',
      width: meta.plannable ? 'half' : 'full',
      node: (
        <FormFieldShell label={ui.absences.fieldSubstitute}>
          <SubstituteField
            value={form.substituteId}
            person={substitute}
            excludeId={form.userId}
            onChange={(substituteId) => patch({ substituteId })}
          />
        </FormFieldShell>
      ),
    },
    {
      id: 'comment',
      width: 'full',
      node: (
        <FormFieldShell label={ui.absences.fieldComment}>
          <Textarea
            value={form.comment}
            onChange={(event) => patch({ comment: event.target.value })}
            placeholder={ui.absences.commentPlaceholder}
            aria-label={ui.absences.fieldComment}
            maxLength={ABSENCE_COMMENT_MAX}
            className="min-h-16 text-sm"
          />
        </FormFieldShell>
      ),
    },
  );
  return items;
}
