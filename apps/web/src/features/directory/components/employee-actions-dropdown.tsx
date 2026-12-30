import {
  KeyRound,
  Mail,
  MoreHorizontal,
  RotateCcw,
  ShieldMinus,
  ShieldPlus,
  UserCheck,
  UserMinus,
} from 'lucide-react';
import { ui, type UserCard } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';

/** Десктопное меню «⋯» действий администратора в карточке сотрудника (#923, #2043). */
export function EmployeeActionsDropdown({
  card,
  isSelf,
  showAdminToggle,
  isAdmin,
  canReset,
  canChangeEmail,
  pending,
  onReissue,
  onCancelInvitation,
  onDeactivate,
  onActivate,
  onGrantAdmin,
  onRevokeAdmin,
  onResetPassword,
  onChangeEmail,
}: {
  card: UserCard;
  isSelf: boolean;
  showAdminToggle: boolean;
  isAdmin: boolean;
  canReset: boolean;
  canChangeEmail: boolean;
  pending: boolean;
  onReissue: () => void;
  onCancelInvitation: () => void;
  onDeactivate: () => void;
  onActivate: () => void;
  onGrantAdmin: () => void;
  onRevokeAdmin: () => void;
  onResetPassword: () => void;
  onChangeEmail: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="lg"
          className="shrink-0 px-2.5 text-muted-foreground"
          aria-label={ui.employees.actions}
          title={ui.employees.actions}
        >
          {/* Три точки — на любой ширине: подпись «Действия» и шеврон
              убраны, меню открывается вверх (вердикт приёмки 18.11.2026). */}
          <MoreHorizontal className="size-4" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-60">
        {card.status === 'invited' ? (
          <>
            <DropdownMenuItem disabled={pending} onSelect={onReissue}>
              <RotateCcw />
              {ui.employees.inviteReissue}
            </DropdownMenuItem>
            {canChangeEmail ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem disabled={pending} onSelect={onChangeEmail}>
                  <Mail />
                  {ui.employees.changeEmail}
                </DropdownMenuItem>
              </>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              disabled={pending}
              onSelect={onCancelInvitation}
            >
              <UserMinus />
              {ui.employees.inviteCancel}
            </DropdownMenuItem>
          </>
        ) : card.status === 'active' ? (
          <>
            <DropdownMenuItem
              variant="destructive"
              disabled={isSelf || pending}
              title={isSelf ? ui.employees.selfDeactivateHint : undefined}
              onSelect={onDeactivate}
            >
              <UserMinus />
              {ui.employees.deactivateEmployee}
            </DropdownMenuItem>
            {showAdminToggle ? (
              <>
                <DropdownMenuSeparator />
                {isAdmin ? (
                  <DropdownMenuItem disabled={pending} onSelect={onRevokeAdmin}>
                    <ShieldMinus />
                    {ui.employees.revokeAdmin}
                  </DropdownMenuItem>
                ) : (
                  <DropdownMenuItem disabled={pending} onSelect={onGrantAdmin}>
                    <ShieldPlus />
                    {ui.employees.grantAdmin}
                  </DropdownMenuItem>
                )}
              </>
            ) : null}
            {canChangeEmail ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem disabled={pending} onSelect={onChangeEmail}>
                  <Mail />
                  {ui.employees.changeEmail}
                </DropdownMenuItem>
              </>
            ) : null}
            {canReset && !isSelf ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem disabled={pending} onSelect={onResetPassword}>
                  <KeyRound />
                  {ui.employees.resetLink}
                </DropdownMenuItem>
              </>
            ) : null}
          </>
        ) : (
          <>
            <DropdownMenuItem disabled={pending} onSelect={onActivate}>
              <UserCheck />
              {ui.employees.activateEmployee}
            </DropdownMenuItem>
            {canChangeEmail ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem disabled={pending} onSelect={onChangeEmail}>
                  <Mail />
                  {ui.employees.changeEmail}
                </DropdownMenuItem>
              </>
            ) : null}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
