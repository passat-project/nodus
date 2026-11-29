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

  const existingQuery = useEmployeeAbsences(
    form.userId,
    form.startDate,
    shiftAbsenceDate(form.startDate, EXISTING_WINDOW_DAYS),
  );
  const existing = (existingQuery.data?.items ?? []).filter((item) => item.userId === form.userId);
  const editingId = editing?.id ?? null;
  const issue = absenceFormIssue(form, existing, editingId);
  const overlap = sickVacationOverlap(form, existing, editingId);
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
    if (issue) return;
    if (editing) {
      const changes = toUpdatePatch(form, editing);
      if (changes) updateAbsence.mutate({ id: editing.id, patch: changes });
    } else {
      createAbsence.mutate(toCreateBody(form, overlap));
    }
    onClose();
  }

  const items = absenceFormItems({
    form,
    setForm,
    person: form.userId ? (byId.get(form.userId) ?? null) : null,
    substitute: form.substituteId ? (byId.get(form.substituteId) ?? null) : null,
    choices,
    types,
    dayCount,
    onPickEmployee: pickEmployee,
  });

  return (
    <form onSubmit={submit} className="flex max-h-[80vh] flex-col">
      <div className="flex flex-col gap-3 overflow-y-auto px-5 py-4">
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
      <div className="flex h-12 shrink-0 items-center gap-2 px-5">
        {editing ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="-ml-2 text-danger hover:text-danger"
            onClick={onAskDelete}
          >
            <Trash2 data-icon="inline-start" />
            {ui.absences.delete}
          </Button>
        ) : null}
        {issue && form.userId ? (
          <p role="alert" className="min-w-0 truncate text-xs text-danger" title={issue}>
            {issue}
          </p>
        ) : null}
        <Button type="button" size="sm" variant="ghost" className="ml-auto" onClick={onClose}>
          {ui.common.cancel}
        </Button>
        <Button type="submit" size="sm" disabled={issue !== null}>
          {editing ? ui.common.save : ui.common.create}
        </Button>
      </div>
    </form>
  );
}
