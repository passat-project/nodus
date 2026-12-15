import { useEffect, useState } from 'react';
import type { InvitationCreated } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { cn } from '@nodus/ui/lib/utils';

import { InviteDialogForm } from './invite-dialog-form.js';
import { formatTokenExpiresAt, TokenLinkField } from './invitation-link-dialog.js';
import { MailDeliveryStatusBanner } from './mail-delivery-status-banner.js';

interface CreatedInviteState {
  /** Ответ API с токеном, путём, сроком и статусом доставки письма. */
  invitation: InvitationCreated;
  /** Нормализованная рабочая почта приглашённого сотрудника. */
  email: string;
}

/**
 * Приглашение сотрудника по ссылке (#101, #991): форма (ФИО, почта, должность,
 * подразделение, необязательные ставка и дата приёма) → шаг «ссылка готова»
 * со статусом доставки письма и запасным полем ссылки (вердикт В4).
 *
 * Шаг «ссылка» сбрасывается НЕ на закрытии, а при следующем открытии: сброс
 * на закрытии перерисовывал контент в форму во время fade-out, `autoFocus`
 * поля «Фамилия» выдёргивал браузерное автозаполнение (вердикт 23.11.2026).
 */
export function InviteDialog({
  open,
  onOpenChange,
  initialDepartmentId = null,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Предвыбранный отдел из панели/меню подразделения (#881). */
  initialDepartmentId?: string | null;
}) {
  const [created, setCreated] = useState<CreatedInviteState | null>(null);
  const link = created ? `${window.location.origin}${created.invitation.path}` : '';
  // Новое открытие — всегда с формы: сброс перенесён из закрытия.
  useEffect(() => {
    if (open) setCreated(null);
  }, [open]);

  function close(): void {
    onOpenChange(false);
  }

  const linkLabel =
    created?.invitation.mailDelivery.status === 'sent'
      ? ui.mail.delivery.backupLinkLabel
      : ui.employees.inviteLinkLabel;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) onOpenChange(true);
        else close();
      }}
    >
      <DialogContent
        className={cn(
          'w-full sm:max-w-lg',
          // Форма приглашения — фиксированная высота: середина скроллится,
          // заголовок и кнопки закреплены. Шаг «ссылка» остаётся компактным.
          created === null && 'flex h-[min(90dvh,32rem)] flex-col overflow-hidden',
        )}
      >
        <DialogHeader className="shrink-0">
          <DialogTitle>
            {created ? ui.employees.inviteLinkTitle : ui.employees.inviteTitle}
          </DialogTitle>
          <DialogDescription>
            {created ? ui.employees.inviteLinkLead : ui.employees.inviteLead}
          </DialogDescription>
        </DialogHeader>

        {created ? (
          <>
            <div data-mobile-form-body="" className="flex flex-col gap-4 pt-2">
              <MailDeliveryStatusBanner
                email={created.email}
                mailDelivery={created.invitation.mailDelivery}
              />
              <TokenLinkField link={link} label={linkLabel} />
              <p className="text-sm text-muted-foreground">
                {ui.employees.inviteLinkExpires}{' '}
                <span className="font-medium text-foreground tabular-nums">
                  {formatTokenExpiresAt(created.invitation.expiresAt)}
                </span>
              </p>
            </div>
            <DialogFooter>
              <Button variant="ghost" onClick={close}>
                {ui.common.close}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <InviteDialogForm
            initialDepartmentId={initialDepartmentId}
            onCreated={(invitation, email) => setCreated({ invitation, email })}
            onClose={close}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
