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
import {
  DEFAULT_WORK_END,
  DEFAULT_WORK_START,
  withAbsenceTime,
  withEndDate,
  withOpenEnd,
  withStartDate,
  withType,
  type AbsenceFormState,
} from '../lib/absence-form.js';
import {
  DateField,
  EmployeeField,
  StaticField,
  SubstituteField,
  TypeField,
  type PersonBadgeInfo,
} from './absence-dialog-fields.js';

const STATUS_OPTIONS = [
  { value: 'planned', label: ui.absences.planned },
  { value: 'confirmed', label: ui.absences.confirmed },
] as const;

/**
 * Поля окна отсутствия на общей сетке окон (#1097, #1485): сотрудник → причина
 * (от неё зависит набор полей — стоит сразу после сотрудника) → период → статус
 * (для согласуемых типов при наличии права оформлять сразу: «Запланировано» или
 * «Оформлено») → заместитель → комментарий. Подсказок под полями нет (канон форм).
 */
export function absenceFormItems({
  form,
  setForm,
  person,
  substitute,
  choices,
  types,
  dayCount,
  canCreateConfirmed,
  isEditing,
  isEditingPlanned,
  onPickEmployee,
}: {
  form: AbsenceFormState;
  setForm: Dispatch<SetStateAction<AbsenceFormState>>;
  person: PersonBadgeInfo | null;
  substitute: PersonBadgeInfo | null;
  choices: 'all' | readonly UserListItem[] | null;
  types: readonly AbsenceType[];
  /** Календарных дней в периоде; `null` — период открыт или задан неверно. */
  dayCount: number | null;
  /** Может ли зритель выбрать статус «Оформлено» для этого сотрудника (В2, #1485). */
  canCreateConfirmed: boolean;
  /** Режим редактирования существующей записи. */
  isEditing: boolean;
  /** Редактируется существующая заявка в статусе `planned`: перевод в `confirmed` — только через согласование. */
  isEditingPlanned?: boolean;
  onPickEmployee: (userId: string) => void;
}): FormGridItem[] {
  const meta = ABSENCE_TYPES[form.type];
  /** Показывать ли переключатель статуса «Запланировано / Оформлено». */
  const showStatusPicker = canCreateConfirmed && !meta.restricted && !isEditingPlanned;
  /** Один день — можно задать время внутри пикера даты. */
  const singleDay = form.startDate === form.endDate && !form.openEnd;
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
            onChange={(type) =>
              setForm((prev) => withType(prev, type, canCreateConfirmed && !isEditingPlanned))
            }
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
            time={singleDay ? form.startTime : undefined}
            defaultTime={DEFAULT_WORK_START}
            onTimeChange={(startTime) =>
              setForm((prev) => withAbsenceTime(prev, 'start', startTime))
            }
            onChange={(startDate) => setForm((prev) => withStartDate(prev, startDate))}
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
              time={singleDay ? form.endTime : undefined}
              defaultTime={DEFAULT_WORK_END}
              onTimeChange={(endTime) => setForm((prev) => withAbsenceTime(prev, 'end', endTime))}
              onChange={(endDate) => setForm((prev) => withEndDate(prev, endDate))}
            />
          )}
        </FormFieldShell>
      ),
    },
  ];
  if (meta.openEnded) {
    items.push({
      id: 'open-end',
      width: 'full',
      node: (
        <label className="flex w-fit cursor-pointer items-center gap-2 text-sm">
          <Checkbox
            checked={form.openEnd}
            onCheckedChange={(checked) => setForm((prev) => withOpenEnd(prev, checked === true))}
          />
          {ui.absences.noEndDate}
        </label>
      ),
    });
  }
  if (showStatusPicker) {
    items.push({
      id: 'status',
      width: 'half',
      node: (
        <FormFieldShell label={ui.absences.fieldStatus}>
          <SegmentedControl
            value={form.status === 'rejected' ? 'planned' : form.status}
            options={STATUS_OPTIONS}
            onChange={(status) => patch({ status })}
            ariaLabel={ui.absences.fieldStatus}
            activeClassName={SEGMENTED_ACTIVE_TONAL}
          />
        </FormFieldShell>
      ),
    });
  } else if (!canCreateConfirmed && !meta.restricted && !isEditing) {
    items.push({
      id: 'planned-hint',
      width: 'full',
      node: (
        <p className="rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
          {ui.absences.plannedSubmitHint}
        </p>
      ),
    });
  }
  items.push(
    {
      id: 'substitute',
      width: showStatusPicker ? 'half' : 'full',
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
