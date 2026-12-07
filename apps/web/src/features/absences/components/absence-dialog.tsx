import { useState } from 'react';
import { ui, type Absence, type AbsenceViewerScope, type UserListItem } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';

import { formatAbsencePeriod } from '../../../shared/absences/absence-text.js';
import { withoutPatronymic } from '../../../shared/lib/format.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import { useDeleteAbsence } from '../api/absences-api.js';
import type { AbsenceFormPrefill } from '../lib/absence-form.js';
import { AbsenceTypeLabel } from './absence-dialog-fields.js';
import { AbsenceFormBody } from './absence-form-body.js';

/** Что открыто в окне: новая запись (с подставленными полями) или существующая. */
export type AbsenceDialogMode =
  { kind: 'create'; prefill: AbsenceFormPrefill } | { kind: 'edit'; absence: Absence };

const HEADER = 'px-5 pt-4 pb-0';
const TITLE = 'text-base font-semibold';
const FOOTER = 'h-12 shrink-0 flex-row items-center justify-end gap-2 px-5';

/**
 * Окно отсутствия (#1097): создание, правка, просмотр и удаление записи.
 * Запись, которую зрителю менять нельзя (чужая; своя, внесённая кадрами),
 * открывается на просмотр. Удаление подтверждается в этом же окне —
 * адресно: чья запись, причина и период. Форму случайный мимо-клик не
 * закрывает (канон окон с вводом); просмотр и подтверждение — закрывает.
 */
export function AbsenceDialog({
  mode,
  users,
  scope,
  today,
  onClose,
}: {
  mode: AbsenceDialogMode;
  users: readonly UserListItem[];
  scope: AbsenceViewerScope;
  today: string;
  onClose: () => void;
}) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const deleteAbsence = useDeleteAbsence();
  const absence = mode.kind === 'edit' ? mode.absence : null;
  const readOnly = absence !== null && !absence.canEdit;
  const person = absence ? (users.find((user) => user.id === absence.userId) ?? null) : null;
  const name = person ? withoutPatronymic(person.displayName) : ui.common.notSet;
  const period = absence
    ? formatAbsencePeriod(absence.startDate, absence.endDate, today, absence)
    : '';
  const guarded = !readOnly && !confirmDelete;
  const readOnlyHint =
    absence?.type === 'absenteeism' ? ui.absences.readOnlyHintRestricted : ui.absences.readOnlyHint;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-w-lg gap-0 p-0 sm:max-w-lg"
        showCloseButton={false}
        {...(guarded ? { 'aria-describedby': undefined } : {})}
        onInteractOutside={guarded ? (event) => event.preventDefault() : undefined}
      >
        {absence && confirmDelete ? (
          <>
            <DialogHeader className={HEADER}>
              <DialogTitle className={TITLE}>{ui.absences.deleteTitle}</DialogTitle>
            </DialogHeader>
            <DialogDescription
              data-mobile-form-body=""
              className="px-5 py-4 text-sm text-muted-foreground"
            >
              {ui.absences.deleteText(name, ui.absences.types[absence.type], period)}
            </DialogDescription>
            <DialogFooter className={FOOTER}>
              <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>
                {ui.common.cancel}
              </Button>
              <Button
                size="sm"
                variant="destructive"
                onClick={() => {
                  deleteAbsence.mutate(absence.id);
                  onClose();
                }}
              >
                {ui.absences.delete}
              </Button>
            </DialogFooter>
          </>
        ) : absence && readOnly ? (
          <>
            <DialogHeader className={HEADER}>
              <DialogTitle className={TITLE}>{ui.absences.dialogEdit}</DialogTitle>
            </DialogHeader>
            <div data-mobile-form-body="" className="flex flex-col gap-3 px-5 py-4 text-sm">
              <div className="flex min-w-0 items-center gap-2">
                <PersonAvatar
                  name={person?.displayName ?? ''}
                  avatarUrl={person?.avatarUrl}
                  decorative
                  title=""
                  className="size-6 shrink-0"
                />
                <span className="min-w-0 truncate font-medium">{name}</span>
              </div>
              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                <AbsenceTypeLabel type={absence.type} />
                <span className="font-mono text-body-xs text-muted-foreground tabular-nums">
                  {period}
                </span>
                {absence.status === 'planned' ? (
                  <span className="rounded-md bg-muted px-1.5 py-0.5 text-label-sm text-muted-foreground">
                    {ui.absences.planned}
                  </span>
                ) : null}
              </div>
              {absence.substitute ? (
                <p className="text-secondary-foreground">
                  {ui.absences.substitute(withoutPatronymic(absence.substitute.displayName))}
                </p>
              ) : null}
              {absence.comment ? (
                <p className="rounded-lg bg-muted px-3 py-2 text-xs whitespace-pre-wrap text-secondary-foreground">
                  {absence.comment}
                </p>
              ) : null}
              {absence.createdBy ? (
                <p className="text-xs text-muted-foreground">
                  {ui.absences.createdBy(withoutPatronymic(absence.createdBy.displayName))}
                </p>
              ) : null}
              <DialogDescription className="text-xs text-muted-foreground">
                {readOnlyHint}
              </DialogDescription>
            </div>
            <DialogFooter className={FOOTER}>
              <Button size="sm" variant="ghost" onClick={onClose}>
                {ui.common.close}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader className={HEADER}>
              <DialogTitle className={TITLE}>
                {absence ? ui.absences.dialogEdit : ui.absences.dialogNew}
              </DialogTitle>
            </DialogHeader>
            <AbsenceFormBody
              editing={absence}
              prefill={mode.kind === 'create' ? mode.prefill : {}}
              users={users}
              scope={scope}
              today={today}
              onClose={onClose}
              onAskDelete={() => setConfirmDelete(true)}
            />
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
