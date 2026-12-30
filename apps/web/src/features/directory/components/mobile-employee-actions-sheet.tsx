import {
  KeyRound,
  Mail,
  MoreHorizontal,
  Pencil,
  RotateCcw,
  ShieldMinus,
  ShieldPlus,
  UserCheck,
  UserMinus,
} from 'lucide-react';
import { ui, type UserCard } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { AdaptiveSheet } from '../../../shared/ui/adaptive-sheet.js';

export interface MobileEmployeeActionsSheetProps {
  /** Открыта ли шторка действий. */
  open: boolean;
  /** Управление открытием шторки. */
  onOpenChange: (open: boolean) => void;
  /** Карточка сотрудника. */
  card: UserCard;
  /** Текущий пользователь смотрит свою карточку. */
  isSelf: boolean;
  /** Есть ли роль администратора в системе и у сотрудника. */
  hasAdminRole: boolean;
  isAdmin: boolean;
  /** Право сбрасывать пароль. */
  canReset: boolean;
  /** Право менять рабочую почту (логин) в «Режиме администратора» (#2043). */
  canChangeEmail?: boolean;
  /** Выполняется ли сейчас какое-либо действие над сотрудником (W9-17). */
  pending: boolean;
  /** Опциональный пункт редактирования профиля (в чужой карточке, где внизу кнопки связи). */
  onEdit?: () => void;
  onReissue: () => void;
  onCancelInvitation: () => void;
  onDeactivate: () => void;
  onActivate: () => void;
  onGrantAdmin: () => void;
  onRevokeAdmin: () => void;
  onResetPassword: () => void;
  onChangeEmail?: () => void;
}

const rowCls =
  'flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium transition-colors active:bg-accent disabled:opacity-45';

/**
 * Полноширинная мобильная шторка действий администратора в карточке сотрудника (`< 768px`, #1283):
 * заменяет мелкий десктопный `DropdownMenu` на удобный Bottom Sheet с крупными строками (≥ 48px).
 */
export function MobileEmployeeActionsSheet({
  open,
  onOpenChange,
  card,
  isSelf,
  hasAdminRole,
  isAdmin,
  canReset,
  canChangeEmail = false,
  pending,
  onEdit,
  onReissue,
  onCancelInvitation,
  onDeactivate,
  onActivate,
  onGrantAdmin,
  onRevokeAdmin,
  onResetPassword,
  onChangeEmail,
}: MobileEmployeeActionsSheetProps) {
  const run = (fn: () => void) => {
    onOpenChange(false);
    fn();
  };

  return (
    <>
      <button
        type="button"
        onClick={() => onOpenChange(true)}
        aria-label={ui.employees.actions}
        aria-expanded={open}
        title={ui.employees.actions}
        className="flex size-11 shrink-0 items-center justify-center rounded-lg border border-border bg-card text-foreground transition-colors active:bg-accent"
      >
        <MoreHorizontal className="size-5" aria-hidden />
      </button>

      <AdaptiveSheet
        open={open}
        onOpenChange={onOpenChange}
        title={ui.mobile.sheet.employeeActionsTitle}
      >
        <div className="flex flex-col gap-0.5 p-2">
          {onEdit ? (
            <>
              <button
                type="button"
                disabled={pending}
                onClick={() => run(onEdit)}
                className={cn(rowCls, 'text-foreground')}
              >
                <Pencil className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                <span>{ui.employees.editProfile}</span>
              </button>
              <div className="my-1 h-px bg-border" />
            </>
          ) : null}

          {card.status === 'invited' ? (
            <>
              <button
                type="button"
                disabled={pending}
                onClick={() => run(onReissue)}
                className={cn(rowCls, 'text-foreground')}
              >
                <RotateCcw className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                <span>{ui.employees.inviteReissue}</span>
              </button>
              {canChangeEmail && onChangeEmail ? (
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => run(onChangeEmail)}
                  className={cn(rowCls, 'text-foreground')}
                >
                  <Mail className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                  <span>{ui.employees.changeEmail}</span>
                </button>
              ) : null}
              <button
                type="button"
                disabled={pending}
                onClick={() => run(onCancelInvitation)}
                className={cn(rowCls, 'text-danger')}
              >
                <UserMinus className="size-4 shrink-0" strokeWidth={1.75} />
                <span>{ui.employees.inviteCancel}</span>
              </button>
            </>
          ) : card.status === 'active' ? (
            <>
              {hasAdminRole ? (
                isAdmin ? (
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => run(onRevokeAdmin)}
                    className={cn(rowCls, 'text-foreground')}
                  >
                    <ShieldMinus
                      className="size-4 shrink-0 text-muted-foreground"
                      strokeWidth={1.75}
                    />
                    <span>{ui.employees.revokeAdmin}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => run(onGrantAdmin)}
                    className={cn(rowCls, 'text-foreground')}
                  >
                    <ShieldPlus
                      className="size-4 shrink-0 text-muted-foreground"
                      strokeWidth={1.75}
                    />
                    <span>{ui.employees.grantAdmin}</span>
                  </button>
                )
              ) : null}
              {canChangeEmail && onChangeEmail ? (
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => run(onChangeEmail)}
                  className={cn(rowCls, 'text-foreground')}
                >
                  <Mail className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                  <span>{ui.employees.changeEmail}</span>
                </button>
              ) : null}
              {canReset && !isSelf ? (
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => run(onResetPassword)}
                  className={cn(rowCls, 'text-foreground')}
                >
                  <KeyRound className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                  <span>{ui.employees.resetLink}</span>
                </button>
              ) : null}
              <div className="my-1 h-px bg-border" />
              <button
                type="button"
                disabled={isSelf || pending}
                onClick={() => run(onDeactivate)}
                className={cn(rowCls, 'text-danger')}
              >
                <UserMinus className="size-4 shrink-0" strokeWidth={1.75} />
                <span>{ui.employees.deactivateEmployee}</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={pending}
                onClick={() => run(onActivate)}
                className={cn(rowCls, 'text-foreground')}
              >
                <UserCheck className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                <span>{ui.employees.activateEmployee}</span>
              </button>
              {canChangeEmail && onChangeEmail ? (
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => run(onChangeEmail)}
                  className={cn(rowCls, 'text-foreground')}
                >
                  <Mail className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                  <span>{ui.employees.changeEmail}</span>
                </button>
              ) : null}
            </>
          )}
        </div>
      </AdaptiveSheet>
    </>
  );
}
