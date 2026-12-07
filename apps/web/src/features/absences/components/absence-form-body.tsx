import { Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import {
  absenceDayCount,
  shiftAbsenceDate,
  ui,
  type Absence,
  type AbsenceViewerScope,
  type UserListItem,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { DialogFooter } from '@nodus/ui/components/dialog';

import { FormGrid } from '../../../shared/forms/form-grid.js';
import { useCreateAbsence, useEmployeeAbsences, useUpdateAbsence } from '../api/absences-api.js';
import {
  absenceFormFromRecord,
  absenceFormIssue,
  allowedAbsenceTypes,
  initialAbsenceForm,
  sickVacationOverlap,
  toCreateBody,
  toUpdatePatch,
  withType,
  type AbsenceFormPrefill,
  type AbsenceFormState,
} from '../lib/absence-form.js';
import { absenceFormItems } from './absence-form-items.js';
import { AbsenceOverlapBlock } from './absence-overlap-block.js';

/** Сколько дней вперёд от начала периода читаются записи сотрудника:
 *  пересечения с отпуском и открытый период (окно запроса ≤ 400 дней). */
const EXISTING_WINDOW_DAYS = 399;

/**
 * Форма окна отсутствия (#1097). Отказ виден до отправки (те же правила, что
 * на сервере), поэтому сохранение оптимистично: окно закрывается сразу,
 * полоса уже на графике; редкий отказ сервера вернёт её назад с сообщением.
 */
export function AbsenceFormBody({
  editing,
  prefill,
  users,
  scope,
  today,
  onClose,
  onAskDelete,
}: {
  editing: Absence | null;
  prefill: AbsenceFormPrefill;
  users: readonly UserListItem[];
  scope: AbsenceViewerScope;
  today: string;
  onClose: () => void;
  onAskDelete: () => void;
}) {
  const [form, setForm] = useState<AbsenceFormState>(() =>
    editing ? absenceFormFromRecord(editing) : initialAbsenceForm(prefill, today),
  );
  const createAbsence = useCreateAbsence();
  const updateAbsence = useUpdateAbsence();

  const byId = new Map(users.map((user) => [user.id, user] as const));
  const allowed = allowedAbsenceTypes(scope, form.userId);
  // Причина записи остаётся в списке, даже если зрителю её не поставить
  // заново (запись кадров, открытая на просмотр полей).
  const types = allowed.includes(form.type) ? allowed : [form.type, ...allowed];

  // Кому зритель может внести отсутствие: кадры — всем, руководитель — себе и
  // подчинённым, остальные — только себе (тогда выбора нет).
  const own = users.filter(
    (user) =>
      user.status === 'active' && (user.id === scope.actorId || scope.subordinateIds.has(user.id)),
  );
  const choices = editing ? null : scope.all ? 'all' : own.length > 1 ? own : null;

  // Записи сотрудника нужны только для проверки пересечения больничного с отпуском
  // (при создании) и конфликта второго открытого периода (`openEnd`).
  const needsExisting =
    form.userId !== null && ((editing === null && form.type === 'sick') || form.openEnd);
  const queryFrom = form.openEnd && today < form.startDate ? today : form.startDate;
  const existingQuery = useEmployeeAbsences(
    needsExisting ? form.userId : null,
    queryFrom,
    shiftAbsenceDate(queryFrom, EXISTING_WINDOW_DAYS),
  );
  const existing = (existingQuery.data?.items ?? []).filter((item) => item.userId === form.userId);
  const editingId = editing?.id ?? null;
  const issue = absenceFormIssue(form, existing, editingId);
  const overlap = sickVacationOverlap(form, existing, editingId);
  // Не даём отправить форму, пока грузится проверка пересечений/открытых периодов.
  const checkingExisting = needsExisting && existingQuery.isFetching;
  const dayCount =
    !form.openEnd && form.endDate >= form.startDate
      ? absenceDayCount(form.startDate, form.endDate)
      : null;

  function pickEmployee(userId: string) {
    setForm((prev) => {
      const substituteId = prev.substituteId === userId ? null : prev.substituteId;
      const next = { ...prev, userId, substituteId };
      const nextAllowed = allowedAbsenceTypes(scope, userId);
      return nextAllowed.includes(next.type) ? next : withType(next, nextAllowed[0] ?? 'vacation');
    });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (issue || checkingExisting) return;
    if (editing) {
      const changes = toUpdatePatch(form, editing);
      if (changes) updateAbsence.mutate({ id: editing.id, patch: changes });
    } else {
      createAbsence.mutate(toCreateBody(form, overlap));
    }
    onClose();
  }

  const substitute = form.substituteId
    ? (byId.get(form.substituteId) ??
      (editing?.substitute?.id === form.substituteId ? editing.substitute : null))
    : null;

  const items = absenceFormItems({
    form,
    setForm,
    person: form.userId ? (byId.get(form.userId) ?? null) : null,
    substitute,
    choices,
    types,
    dayCount,
    onPickEmployee: pickEmployee,
  });

  return (
    <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col md:max-h-[80vh]">
      <div
        data-mobile-form-body=""
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4"
      >
        <FormGrid items={items} />
        {overlap ? (
          <AbsenceOverlapBlock
            overlap={overlap}
            form={form}
            today={today}
            onChange={(vacationAdjust) => setForm((prev) => ({ ...prev, vacationAdjust }))}
          />
        ) : null}
      </div>
      {issue && form.userId ? (
        <p role="alert" className="px-5 pt-1 text-xs leading-snug text-danger">
          {issue}
        </p>
      ) : null}
      <DialogFooter className="h-12 shrink-0 flex-row items-center gap-2 px-5">
        {editing ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="text-danger hover:text-danger md:-ml-2"
            onClick={onAskDelete}
          >
            <Trash2 data-icon="inline-start" />
            {ui.absences.delete}
          </Button>
        ) : null}
        <Button type="button" size="sm" variant="ghost" className="md:ml-auto" onClick={onClose}>
          {ui.common.cancel}
        </Button>
        <Button type="submit" size="sm" disabled={issue !== null || checkingExisting}>
          {editing ? ui.common.save : ui.common.create}
        </Button>
      </DialogFooter>
    </form>
  );
}
