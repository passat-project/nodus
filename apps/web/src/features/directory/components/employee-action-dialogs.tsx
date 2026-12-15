import type { InvitationCreated, IssuePasswordResetResponse, UserCard } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@nodus/ui/components/dialog';

import { InvitationLinkDialog } from './invitation-link-dialog.js';

export type EmployeeConfirmAction =
  'deactivate' | 'grant' | 'revoke' | 'reset' | 'cancel-invitation';

const CONFIRM_TEXTS: Record<
  EmployeeConfirmAction,
  { title: string; text: string; confirm: string }
> = {
  deactivate: {
    title: ui.employees.deactivateTitle,
    text: ui.employees.deactivateText,
    confirm: ui.employees.deactivateConfirm,
  },
  grant: {
    title: ui.employees.grantAdminTitle,
    text: ui.employees.grantAdminText,
    confirm: ui.employees.grantAdmin,
  },
  revoke: {
    title: ui.employees.revokeAdminTitle,
    text: ui.employees.revokeAdminText,
    confirm: ui.employees.revokeAdmin,
  },
  reset: {
    title: ui.employees.resetConfirmTitle,
    text: ui.employees.resetConfirmText,
    confirm: ui.employees.resetLink,
  },
  'cancel-invitation': {
    title: ui.employees.inviteCancelTitle,
    text: ui.employees.inviteCancelText,
    confirm: ui.employees.inviteCancelConfirm,
  },
};

/** Диалоги подтверждения административных действий и выдачи ссылок карточки сотрудника (#923). */
export function EmployeeActionDialogs({
  card,
  confirm,
  pending,
  link,
  onCloseConfirm,
  onConfirm,
  onCloseLink,
}: {
  card: UserCard;
  confirm: EmployeeConfirmAction | null;
  pending: boolean;
  link: IssuePasswordResetResponse | InvitationCreated | null;
  onCloseConfirm: () => void;
  onConfirm: (action: EmployeeConfirmAction) => void;
  onCloseLink: () => void;
}) {
  const current = confirm ? CONFIRM_TEXTS[confirm] : null;
  const isInviteLink = link?.path.startsWith('/invite/') ?? false;

  return (
    <>
      <Dialog open={current !== null} onOpenChange={(open) => (open ? null : onCloseConfirm())}>
        <DialogContent className="w-full bg-card sm:max-w-md" showCloseButton={false}>
          <DialogTitle className="text-lg leading-tight font-semibold text-foreground">
            {current?.title}
          </DialogTitle>
          {current ? (
            <p
              className="-mt-2 min-w-0 truncate text-sm font-medium text-foreground"
              title={card.displayName}
            >
              {card.displayName}
            </p>
          ) : null}
          <p className="text-sm text-muted-foreground">{current?.text}</p>
          <DialogFooter>
            <Button variant="ghost" onClick={onCloseConfirm}>
              {ui.common.cancel}
            </Button>
            <Button
              variant={
                confirm === 'deactivate' || confirm === 'cancel-invitation'
                  ? 'destructive'
                  : 'default'
              }
              disabled={pending}
              onClick={() => confirm && onConfirm(confirm)}
            >
              {current?.confirm}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {link ? (
        <InvitationLinkDialog
          open
          onOpenChange={(open) => (open ? undefined : onCloseLink())}
          title={isInviteLink ? ui.employees.inviteLinkTitle : ui.employees.resetLinkDone}
          lead={isInviteLink ? ui.employees.inviteLinkLead : ui.employees.resetLinkLead}
          email={card.email}
          mailDelivery={link.mailDelivery}
          link={`${window.location.origin}${link.path}`}
          expiresAt={link.expiresAt}
          expiresLabel={
            isInviteLink ? ui.employees.inviteLinkExpires : ui.employees.resetLinkExpires
          }
        />
      ) : null}
    </>
  );
}
