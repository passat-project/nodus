import { useRef, useState, type FormEvent } from 'react';
import { AlertTriangle, ArrowRight } from 'lucide-react';
import {
  changeUserEmailSchema,
  ErrorCode,
  errorMessages,
  ui,
  type ChangeUserEmailResponse,
  type UserCard,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@nodus/ui/components/dialog';
import { Field, FieldError, FieldLabel } from '@nodus/ui/components/field';
import { Input } from '@nodus/ui/components/input';

import { ApiError } from '../../../shared/api-client.js';
import { toastApiError } from '../../../shared/api/error-toast.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { useChangeUserEmail } from '../api/directory-api.js';
import { MailDeliveryStatusBanner } from './mail-delivery-status-banner.js';

/** Извлекает доменную часть нормализованного email (или `null`, если адрес неполный). */
function emailDomainOf(value: string): string | null {
  const normalized = value.trim().toLowerCase();
  const at = normalized.lastIndexOf('@');
  if (at <= 0 || at >= normalized.length - 1) return null;
  return normalized.slice(at + 1);
}

/** Текст пояснения последствий смены логина в зависимости от статуса и владельца карточки (#2043). */
function consequenceNoteFor(status: UserCard['status'], isSelf: boolean): string {
  if (isSelf) return ui.employees.changeEmailSelfNote;
  if (status === 'invited') return ui.employees.changeEmailInvitedNote;
  if (status === 'deactivated') return ui.employees.changeEmailDeactivatedNote;
  return ui.employees.changeEmailActiveNote;
}

/**
 * Диалог смены рабочей почты (логина) сотрудника в «Режиме администратора» (#2043):
 * - Шаг 1: отображает текущий логин (`readOnly`), принимает новый email (для самого себя —
 *   с повторным вводом адреса для защиты от опечатки) с предупреждением при смене домена;
 * - Шаг 2: показывает итог «Было → Стало», статус доставки письма (`mailDelivery`)
 *   и дальнейшие шаги для сотрудника или администратора.
 */
export function ChangeEmployeeEmailDialog({
  open,
  onOpenChange,
  card,
  onCompleted,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  card: UserCard;
  /** Вызывается при закрытии экрана результата после успешной смены логина (#2043). */
  onCompleted?: () => void;
}) {
  const meId = useAuthStore((state) => state.user?.id);
  const isSelf = card.id === meId;
  const mutation = useChangeUserEmail(card.id);
  const newEmailInputRef = useRef<HTMLInputElement | null>(null);
  const [draftEmail, setDraftEmail] = useState('');
  const [repeatEmail, setRepeatEmail] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [repeatError, setRepeatError] = useState<string | null>(null);
  const [result, setResult] = useState<ChangeUserEmailResponse | null>(null);

  // Сбрасываем форму при смене сотрудника или повторном открытии окна.
  const [prevKey, setPrevKey] = useState(`${card.id}:${open ? '1' : '0'}`);
  const currentKey = `${card.id}:${open ? '1' : '0'}`;
  if (prevKey !== currentKey) {
    setPrevKey(currentKey);
    if (open) {
      setDraftEmail('');
      setRepeatEmail('');
      setFieldError(null);
      setRepeatError(null);
      setResult(null);
    }
  }

  const normalizedDraft = draftEmail.trim().toLowerCase();
  const normalizedRepeat = repeatEmail.trim().toLowerCase();
  const currentEmail = card.email.trim().toLowerCase();
  const currentDomain = emailDomainOf(currentEmail);
  const parsedDraft = changeUserEmailSchema.safeParse({ email: draftEmail });
  const draftDomain = parsedDraft.success ? emailDomainOf(parsedDraft.data.email) : null;
  const domainDiffers =
    parsedDraft.success &&
    currentDomain !== null &&
    draftDomain !== null &&
    draftDomain !== currentDomain;

  function handleClose(nextOpen: boolean) {
    if (!nextOpen && mutation.isPending) return;
    if (!nextOpen && result !== null && onCompleted) {
      onCompleted();
      return;
    }
    onOpenChange(nextOpen);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (mutation.isPending) return;

    const parsed = changeUserEmailSchema.safeParse({ email: draftEmail });
    if (!parsed.success) {
      setFieldError(ui.employees.changeEmailInvalidFormat);
      return;
    }
    if (parsed.data.email === currentEmail) {
      setFieldError(ui.employees.changeEmailSameAsCurrent);
      return;
    }
    if (isSelf && normalizedRepeat !== parsed.data.email) {
      setRepeatError(ui.employees.changeEmailRepeatMismatch);
      return;
    }

    setFieldError(null);
    setRepeatError(null);
    try {
      const response = await mutation.mutateAsync({ email: parsed.data.email });
      setResult(response);
    } catch (error) {
      if (
        error instanceof ApiError &&
        (error.code === ErrorCode.DIRECTORY_EMAIL_TAKEN ||
          error.code === ErrorCode.DIRECTORY_EMAIL_UNCHANGED)
      ) {
        setFieldError(errorMessages[error.code]);
        return;
      }
      toastApiError(error);
    }
  }

  const submitDisabled =
    mutation.isPending || normalizedDraft.length === 0 || (isSelf && normalizedRepeat.length === 0);

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent
        className="w-full bg-card sm:max-w-md"
        showCloseButton={false}
        onInteractOutside={(event) => event.preventDefault()}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          newEmailInputRef.current?.focus();
        }}
      >
        {result ? (
          <>
            <DialogTitle className="text-lg leading-tight font-semibold text-foreground">
              {ui.employees.changeEmailDoneTitle}
            </DialogTitle>
            <p
              className="-mt-2 min-w-0 truncate text-sm font-medium text-foreground"
              title={card.displayName}
            >
              {card.displayName}
            </p>

            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-2 rounded-lg bg-muted/40 px-3 py-2.5 text-sm">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {ui.employees.changeEmailOldLabel}
                  </span>
                  <span
                    className="min-w-0 truncate font-mono text-xs text-muted-foreground line-through"
                    title={result.oldEmail}
                  >
                    {result.oldEmail}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-foreground">
                    <ArrowRight className="size-[0.6rem] text-muted-foreground" aria-hidden />
                    {ui.employees.changeEmailNewResultLabel}
                  </span>
                  <span
                    className="min-w-0 truncate font-mono text-xs font-medium text-foreground"
                    title={result.newEmail}
                  >
                    {result.newEmail}
                  </span>
                </div>
              </div>

              {result.mailDelivery ? (
                <MailDeliveryStatusBanner
                  email={result.newEmail}
                  mailDelivery={result.mailDelivery}
                  variant="email_changed"
                />
              ) : null}

              <p className="text-sm text-muted-foreground">
                {result.keptCurrentSession
                  ? ui.employees.changeEmailSelfDoneNote
                  : result.revokedSessions
                    ? ui.employees.changeEmailSessionsRevokedNote
                    : card.status === 'invited'
                      ? ui.employees.changeEmailInvitedNextStep
                      : ui.employees.changeEmailDeactivatedDoneNote}
              </p>
            </div>

            <DialogFooter>
              <Button type="button" onClick={() => handleClose(false)}>
                {ui.common.close}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <form onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-4">
            <div className="flex flex-col gap-1">
              <DialogTitle className="text-lg leading-tight font-semibold text-foreground">
                {ui.employees.changeEmailTitle}
              </DialogTitle>
              <p
                className="min-w-0 truncate text-sm font-medium text-foreground"
                title={card.displayName}
              >
                {card.displayName}
              </p>
            </div>

            <div className="flex flex-col gap-3">
              <Field>
                <FieldLabel htmlFor="change-email-current">
                  {ui.employees.changeEmailCurrentLabel}
                </FieldLabel>
                <Input
                  id="change-email-current"
                  value={card.email}
                  readOnly
                  tabIndex={-1}
                  className="h-8 shrink-0 cursor-default bg-secondary/50 font-mono text-xs text-muted-foreground focus-visible:border-input focus-visible:ring-0"
                />
              </Field>

              <Field>
                <FieldLabel htmlFor="change-email-next">
                  {ui.employees.changeEmailNewLabel}
                </FieldLabel>
                <Input
                  ref={newEmailInputRef}
                  id="change-email-next"
                  type="email"
                  autoComplete="off"
                  placeholder={ui.employees.changeEmailNewPlaceholder}
                  value={draftEmail}
                  onChange={(event) => {
                    setDraftEmail(event.target.value);
                    if (fieldError) setFieldError(null);
                    if (repeatError) setRepeatError(null);
                  }}
                  aria-invalid={fieldError !== null}
                  className="h-8 shrink-0"
                />
                {fieldError ? <FieldError>{fieldError}</FieldError> : null}
              </Field>

              {isSelf ? (
                <Field>
                  <FieldLabel htmlFor="change-email-repeat">
                    {ui.employees.changeEmailRepeatLabel}
                  </FieldLabel>
                  <Input
                    id="change-email-repeat"
                    type="email"
                    autoComplete="off"
                    placeholder={ui.employees.changeEmailNewPlaceholder}
                    value={repeatEmail}
                    onChange={(event) => {
                      setRepeatEmail(event.target.value);
                      if (repeatError) setRepeatError(null);
                    }}
                    aria-invalid={repeatError !== null}
                    className="h-8 shrink-0"
                  />
                  {repeatError ? <FieldError>{repeatError}</FieldError> : null}
                </Field>
              ) : null}

              {domainDiffers && currentDomain ? (
                <div
                  role="status"
                  data-domain-warning
                  className="flex items-start gap-2.5 rounded-lg border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-warning"
                >
                  <AlertTriangle
                    className="mt-0.5 size-[0.8rem] shrink-0"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <p className="min-w-0 leading-snug">
                    {ui.employees.changeEmailDomainWarningPrefix}{' '}
                    <span className="font-mono font-medium">{currentDomain}</span>{' '}
                    {ui.employees.changeEmailDomainWarningSuffix}
                  </p>
                </div>
              ) : null}

              <p className="text-sm text-muted-foreground">
                {consequenceNoteFor(card.status, isSelf)}
              </p>
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                disabled={mutation.isPending}
                onClick={() => handleClose(false)}
              >
                {ui.common.cancel}
              </Button>
              <Button type="submit" disabled={submitDisabled}>
                {mutation.isPending
                  ? ui.employees.changeEmailSubmitting
                  : ui.employees.changeEmailConfirm}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
