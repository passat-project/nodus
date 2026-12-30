import { ArrowRight } from 'lucide-react';
import { ui, type ChangeUserEmailResponse, type UserCard } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { DialogFooter, DialogTitle } from '@nodus/ui/components/dialog';

import { MailDeliveryStatusBanner } from './mail-delivery-status-banner.js';

/**
 * Поле «Почта (логин)» в окне редактирования профиля (#923, #2043):
 * - отображает текущий логин спокойным системным значением (выделяется и копируется,
 *   но не ловит синюю фокус-рамку редактируемого поля);
 * - для администратора в активном «Режиме администратора» показывает аккуратную
 *   кнопку «Изменить» без рамки прямо на строке поля (работает и для себя, и для других);
 * - в остальных случаях выводит точный контекстный тег.
 */
export function emailLoginHintsOf(params: {
  canChangeEmail: boolean;
  canElevateAdmin: boolean;
  justUpdated?: boolean;
}): {
  hint: string;
  hintShort: string;
} {
  if (params.justUpdated) {
    return {
      hint: ui.employees.emailLoginUpdatedHint,
      hintShort: ui.employees.emailLoginUpdatedTag,
    };
  }
  if (params.canChangeEmail) {
    return {
      hint: ui.employees.emailLoginHint,
      hintShort: ui.employees.emailLoginTag,
    };
  }
  if (params.canElevateAdmin) {
    return {
      hint: ui.employees.emailLoginNeedAdminModeHint,
      hintShort: ui.employees.emailLoginNeedAdminModeTag,
    };
  }
  return {
    hint: ui.employees.emailLoginHint,
    hintShort: ui.employees.emailLoginAdminOnlyTag,
  };
}

/** Строка значения «Почта (логин)» с аккуратной бесрамочной кнопкой «Изменить» (#2043). */
export function EmployeeEmailReadonlyControl({
  email,
  canChangeEmail,
  onChangeEmail,
}: {
  email: string;
  canChangeEmail: boolean;
  onChangeEmail?: () => void;
}) {
  return (
    <div className="flex h-8 min-w-0 items-center gap-1.5 rounded-lg border border-input bg-secondary/50 pr-1.5 pl-2.5">
      <span
        role="textbox"
        aria-readonly="true"
        aria-label={ui.employees.emailLoginLabel}
        title={email}
        className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground select-all"
      >
        {email}
      </span>
      {canChangeEmail && onChangeEmail ? (
        <button
          type="button"
          onClick={onChangeEmail}
          className="shrink-0 rounded-md px-2 py-0.5 text-xs font-medium text-primary transition-colors hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          {ui.employees.changeEmailInlineAction}
        </button>
      ) : null}
    </div>
  );
}

/** Экран результата смены рабочей почты (логина) «Было → Стало» со статусом письма (#2043). */
export function ChangeEmployeeEmailResultView({
  card,
  result,
  onClose,
}: {
  card: UserCard;
  result: ChangeUserEmailResponse;
  onClose: () => void;
}) {
  return (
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
        <Button type="button" onClick={onClose}>
          {ui.common.close}
        </Button>
      </DialogFooter>
    </>
  );
}
