import { useEffect, useRef, useState } from 'react';
import {
  KeyRound,
  MoreHorizontal,
  Pencil,
  RotateCcw,
  ShieldMinus,
  ShieldPlus,
  UserCheck,
  UserMinus,
} from 'lucide-react';
import type { InvitationCreated, IssuePasswordResetResponse, UserCard } from '@nodus/contracts';
import { Permission, SystemRole, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';

import { useRoles } from '../../../shared/api/roles.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import {
  useActivateUser,
  useCancelInvitation,
  useDeactivateUser,
  useIssuePasswordReset,
  useReissueInvitation,
  useUpdateUser,
} from '../api/directory-api.js';
import { EmployeeActionDialogs, type EmployeeConfirmAction } from './employee-action-dialogs.js';
import { MobileEmployeeActionsSheet } from './mobile-employee-actions-sheet.js';

/**
 * Нижняя полоса профиля (#923) — только левая зона карточки, вне скролла:
 * главная кнопка «Редактировать профиль» и «Действия» для администратора
 * (постоянная иконка «три точки» на любой ширине, меню открывается вверх, к
 * содержимому карточки — вердикт приёмки 18.11.2026). Нет кнопок — нет полосы.
 * «Действия» есть и у приглашённого: управление приглашением живёт здесь, а не
 * кнопками в правой зоне (вердикт владельца 23.11.2026).
 */
export function EmployeeProfileBar({
  card,
  canManage,
  onEdit,
  onCloseCard,
}: {
  card: UserCard;
  canManage: boolean;
  onEdit: () => void;
  /** Отмена приглашения закрывает карточку (действие доступно только в ней). */
  onCloseCard?: () => void;
}) {
  const meId = useAuthStore((state) => state.user?.id);
  const isSelf = card.id === meId;
  const editable = isSelf || canManage;
  if (!editable) return null;
  return (
    <div className="flex h-16 shrink-0 items-center gap-2 border-t border-border px-5 @max-[16rem]/zone:px-3">
      {/* Узкая зона (выжата ниже пола профиля 320dp — карточка сжата до пола
          чата, #63): подпись главной уходит, остаётся иконка с aria-label —
          кнопки не вылезают за зону ни на одной ширине. Калибр кнопок — как у
          нижней панели задачи (h-9, 15px): главная в обоих местах нажимается
          одинаково (#923). */}
      <Button
        size="lg"
        className="min-w-0 px-3"
        onClick={onEdit}
        aria-label={ui.employees.editProfile}
      >
        <Pencil className="shrink-0" aria-hidden />
        <span className="hidden truncate @min-[18rem]/zone:inline">{ui.employees.editProfile}</span>
      </Button>
      {canManage ? <EmployeeActionsMenu card={card} onCloseCard={onCloseCard} /> : null}
    </div>
  );
}

/**
 * Действия администратора в «⋯» (вердикты #923 и #101):
 * - активный: уволить / дать–снять администратора / сбросить пароль;
 * - уволенный: только «Вернуть в работу» — после возврата сброс пароля снова
 *   доступен (отдельного «Восстановить доступ» с ссылкой нет, 23.11.2026);
 * - приглашённый: выпустить новую ссылку / отменить приглашение.
 * Себе сброс пароля не показывается и сервер его запрещает
 * (`DIRECTORY_SELF_RESET`); себя уволить нельзя (`DIRECTORY_SELF_DEACTIVATE`).
 * Последнего администратора защищает сервер (`ROLE_LAST_ADMIN`).
 */
export function EmployeeActionsMenu({
  card,
  onCloseCard,
  onEdit,
}: {
  card: UserCard;
  onCloseCard?: () => void;
  /** Опциональное действие редактирования для мобильной шторки чужого профиля (#1283). */
  onEdit?: () => void;
}) {
  const isMobile = useIsMobile();
  const [sheetOpen, setSheetOpen] = useState(false);
  const meId = useAuthStore((state) => state.user?.id);
  const isSelf = card.id === meId;
  const { data: roles } = useRoles();
  const adminRole = roles?.find((role) => role.code === SystemRole.ADMIN);
  const isAdmin = card.roles.some((role) => role.code === SystemRole.ADMIN);
  const deactivate = useDeactivateUser(card.id);
  const activate = useActivateUser(card.id);
  const reset = useIssuePasswordReset(card.id);
  const reissue = useReissueInvitation(card.id);
  const cancel = useCancelInvitation(card.id);
  // Сброс пароля — отдельное право `user.manage` (каталог прав): у HR с
  // directory.manage без него пункта не будет (#816).
  const canReset = useAuthStore(
    (state) => state.user?.permissions.includes(Permission.USER_MANAGE) ?? false,
  );
  // Назначать и снимать «Администратора» из профиля может только действующий
  // администратор (`core.admin` + `role.manage`) и не самому себе (`!isSelf`, #1639).
  const canManageAdmin = useAuthStore((state) => {
    const perms = state.user?.permissions;
    return Boolean(
      perms?.includes(Permission.CORE_ADMIN) && perms?.includes(Permission.ROLE_MANAGE),
    );
  });
  const showAdminToggle = Boolean(adminRole) && !isSelf && canManageAdmin;
  const [link, setLink] = useState<IssuePasswordResetResponse | InvitationCreated | null>(null);
  const grant = useUpdateUser(card.id, { successMessage: ui.employees.grantAdminDone });
  const revoke = useUpdateUser(card.id, { successMessage: ui.employees.revokeAdminDone });
  const [confirm, setConfirm] = useState<EmployeeConfirmAction | null>(null);
  /** Текущий id карточки для отбрасывания устаревших ответов после подмены/размонтирования (W9-17). */
  const activeCardIdRef = useRef<string | null>(card.id);
  /** Синхронный замок против повторного запуска асинхронного действия до перерисовки `pending` (W9-17). */
  const inFlightRef = useRef(false);
  const [prevCardId, setPrevCardId] = useState(card.id);
  if (prevCardId !== card.id) {
    setPrevCardId(card.id);
    setConfirm(null);
    setLink(null);
    setSheetOpen(false);
  }
  useEffect(() => {
    activeCardIdRef.current = card.id;
    return () => {
      activeCardIdRef.current = null;
    };
  }, [card.id]);
  const pending =
    deactivate.isPending ||
    activate.isPending ||
    grant.isPending ||
    revoke.isPending ||
    reset.isPending ||
    reissue.isPending ||
    cancel.isPending;

  function roleIds(add: boolean, roleId: string): string[] {
    const ids = card.roles.map((role) => role.id).filter((id) => id !== roleId);
    return add ? [...ids, roleId] : ids;
  }

  /** Общая обёртка асинхронных мутаций с замком от гонок и проверкой актуальности карточки (W9-17). */
  function runAsync<T>(
    task: () => Promise<T>,
    onSuccess: (result: T) => void,
    closeConfirm = false,
  ) {
    if (pending || inFlightRef.current) return;
    const targetId = card.id;
    inFlightRef.current = true;
    void task()
      .then((result) => {
        if (activeCardIdRef.current !== targetId) return;
        if (closeConfirm) setConfirm(null);
        onSuccess(result);
      })
      .catch(() => {
        if (closeConfirm && activeCardIdRef.current === targetId) setConfirm(null);
      })
      .finally(() => {
        inFlightRef.current = false;
      });
  }

  /** Перевыпуск приглашения с защитой от двойного клика и смены карточки (W9-17). */
  const handleReissue = () => runAsync(() => reissue.mutateAsync(), setLink);

  /** Возврат уволенного сотрудника в работу с защитой от гонок (W9-17). */
  const handleActivate = () => {
    if (!pending && !inFlightRef.current) activate.mutate();
  };

  /** Выполнение подтверждённого административного действия с защитой от гонок (W9-17). */
  function run(action: EmployeeConfirmAction) {
    if (pending || inFlightRef.current) return;
    if (action === 'reset') {
      // Ссылка выпускается ТОЛЬКО после подтверждения (#101): до него сессии не гасятся.
      runAsync(() => reset.mutateAsync(), setLink, true);
      return;
    }
    if (action === 'cancel-invitation') {
      runAsync(
        () => cancel.mutateAsync(),
        () => onCloseCard?.(),
        true,
      );
      return;
    }
    if (action === 'deactivate') deactivate.mutate();
    if (action === 'grant' && adminRole)
      grant.mutate({ body: { roleIds: roleIds(true, adminRole.id) } });
    if (action === 'revoke' && adminRole)
      revoke.mutate({ body: { roleIds: roleIds(false, adminRole.id) } });
    setConfirm(null);
  }

  return (
    <>
      {isMobile ? (
        <MobileEmployeeActionsSheet
          open={sheetOpen}
          onOpenChange={setSheetOpen}
          card={card}
          isSelf={isSelf}
          hasAdminRole={showAdminToggle}
          isAdmin={isAdmin}
          canReset={canReset}
          pending={pending}
          onEdit={onEdit}
          onReissue={handleReissue}
          onCancelInvitation={() => setConfirm('cancel-invitation')}
          onDeactivate={() => setConfirm('deactivate')}
          onActivate={handleActivate}
          onGrantAdmin={() => setConfirm('grant')}
          onRevokeAdmin={() => setConfirm('revoke')}
          onResetPassword={() => setConfirm('reset')}
        />
      ) : (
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
                <DropdownMenuItem disabled={pending} onSelect={handleReissue}>
                  <RotateCcw />
                  {ui.employees.inviteReissue}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  disabled={pending}
                  onSelect={() => setConfirm('cancel-invitation')}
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
                  onSelect={() => setConfirm('deactivate')}
                >
                  <UserMinus />
                  {ui.employees.deactivateEmployee}
                </DropdownMenuItem>
                {showAdminToggle ? (
                  <>
                    <DropdownMenuSeparator />
                    {isAdmin ? (
                      <DropdownMenuItem disabled={pending} onSelect={() => setConfirm('revoke')}>
                        <ShieldMinus />
                        {ui.employees.revokeAdmin}
                      </DropdownMenuItem>
                    ) : (
                      <DropdownMenuItem disabled={pending} onSelect={() => setConfirm('grant')}>
                        <ShieldPlus />
                        {ui.employees.grantAdmin}
                      </DropdownMenuItem>
                    )}
                  </>
                ) : null}
                {canReset && !isSelf ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem disabled={pending} onSelect={() => setConfirm('reset')}>
                      <KeyRound />
                      {ui.employees.resetLink}
                    </DropdownMenuItem>
                  </>
                ) : null}
              </>
            ) : (
              <DropdownMenuItem disabled={pending} onSelect={handleActivate}>
                <UserCheck />
                {ui.employees.activateEmployee}
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}

      <EmployeeActionDialogs
        card={card}
        confirm={confirm}
        pending={pending}
        link={link}
        onCloseConfirm={() => setConfirm(null)}
        onConfirm={run}
        onCloseLink={() => setLink(null)}
      />
    </>
  );
}
