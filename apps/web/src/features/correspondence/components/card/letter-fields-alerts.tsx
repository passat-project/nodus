import { Lock, TriangleAlert } from 'lucide-react';
import type { LetterDetail } from '@nodus/contracts';
import { isFinalState, ui } from '@nodus/contracts';

/**
 * Предупреждения и ошибки над блоком реквизитов карточки письма (#56, #464):
 * баннер ошибки отправки исходящего (`sendError`) и флаги проблем приёма почты.
 */
export function LetterFieldAlerts({ letter }: { letter: LetterDetail }) {
  const mailFlags: string[] = [];
  if (letter.mail?.parseIssue) mailFlags.push(ui.letters.card.mailParseIssue);
  if (letter.mail?.storageIncomplete) mailFlags.push(ui.letters.card.mailStorageIncomplete);
  if (letter.mail?.bodyPdfIssue) mailFlags.push(ui.letters.card.mailBodyPdfIssue);

  return (
    <>
      {letter.sendError ? (
        <div className="mb-3 flex items-start gap-2 rounded-[10px] border border-danger/40 bg-danger/10 p-3 text-xs text-danger">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="font-medium">{ui.letters.outgoing.sendErrorTitle}</p>
            <p className="mt-0.5 break-words opacity-90">{letter.sendError}</p>
          </div>
        </div>
      ) : null}
      {mailFlags.length > 0 ? (
        <div className="mb-3 flex flex-col gap-1 text-xs text-warning">
          {mailFlags.map((flag) => (
            <p key={flag} className="flex items-center gap-1.5">
              <TriangleAlert className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
              {flag}
            </p>
          ))}
        </div>
      ) : null}
    </>
  );
}

/** Подсказка «только для чтения» под реквизитами зарегистрированного письма. */
export function LetterReadOnlyHint({
  letter,
  editable,
}: {
  letter: LetterDetail;
  editable: boolean;
}) {
  if (editable || letter.registeredAt === null || isFinalState(letter.stage.systemState)) {
    return null;
  }
  return (
    <p className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
      <span aria-hidden className="shrink-0 opacity-70">
        <Lock className="size-3.5" />
      </span>
      {ui.letters.card.readOnlyHint}
    </p>
  );
}
