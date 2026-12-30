import { CircleHelp, KeyRound, LogOut, Shield, ShieldOff, UserRound } from 'lucide-react';
import { lazy, Suspense, useState } from 'react';
import { ui } from '@nodus/contracts';
import { toast } from 'sonner';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';

import { useAuthStore } from '../../shared/auth-store.js';
import { PersonAvatarById } from '../../shared/ui/person-avatar.js';
import { LazyAccountSecurityDialog } from '../../features/auth/components/lazy-account-security-dialog.js';
import { LATEST_RELEASE_VERSION } from '../../features/whats-new/model/latest-release-version.js';
import { isUnseen, useWhatsNewStore } from '../../features/whats-new/model/whats-new-store.js';
import { useOpenCard } from './use-card-stack.js';

/** Ленивая загрузка диалога активации режима администратора — не раздувает стартовый бандл (#2018). */
const AdminModeEnableDialog = lazy(() =>
  import('./admin-mode-enable-dialog.js').then((module) => ({
    default: module.AdminModeEnableDialog,
  })),
);

/**
 * Аватарка профиля с меню — ПРАВЫЙ ВЕРХ мягкой рамы, в топбаре СПРАВА от
 * уведомлений (вердикт владельца 15.09.2026: профиль ушёл из служебной полосы,
 * полоса — только аватарки сотрудников). Тот же кегль, что аватарки коллег
 * (size-7), тонкий цветной ободок ring-1 primary/60 отличает свой профиль
 * (вердикт 14.09.2026: ободок, не плашка). Меню — имя, «Профиль» (#751: своя
 * карточка сотрудника тем же стеком, что из проекта/справочника), «Что
 * нового» и выход, вниз-вправо от аватарки (порталы оверлеев z-[70],
 * лестница z).
 *
 * ПРАВИЛО (#738, вердикт владельца 10.11): меню профиля — только действия
 * профиля. Настройки портала живут в левом меню «Настройки» (канон места —
 * #276) и в профиль не возвращаются: пункт «Настройки портала» здесь давал
 * второй, неочевидный вход и дублировал настройку портала.
 *
 * «Что нового» (#1038, #1197): истории обновлений здесь место вместо кнопки
 * топбара (обе поверхности); иконка справки `CircleHelp` выравнивает пункт в
 * едином стиле с «Профиль» и «Выйти» (вердикт владельца 02.12.2026); точка у
 * правого края — последний выпуск ещё не просмотрен этим пользователем.
 */
export function ProfileMenu() {
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const disableAdminMode = useAuthStore((s) => s.disableAdminMode);
  const openCard = useOpenCard();
  const [adminDialogOpen, setAdminDialogOpen] = useState(false);
  const [securityDialogOpen, setSecurityDialogOpen] = useState(false);
  // Локальная константа: narrowing импорта не живёт в замыкании onClick.
  const latestWhatsNewVersion = LATEST_RELEASE_VERSION;
  const unseenWhatsNew = useWhatsNewStore((s) => isUnseen(s.seen, user?.id, latestWhatsNewVersion));
  const showWhatsNew = useWhatsNewStore((s) => s.show);
  const isAdminModeActive = Boolean(user?.adminModeUntil);
  const canElevateAdmin = user?.canElevateAdmin === true;

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={ui.topbar.profile}
            className="shrink-0 rounded-md p-0.5 hover:bg-accent"
          >
            <PersonAvatarById
              userId={user?.id}
              name={user?.displayName ?? ''}
              decorative
              className="size-[1.8rem] shrink-0 ring-1 ring-primary/60"
            />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-52">
          <DropdownMenuLabel>{user?.displayName}</DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            {user ? (
              <DropdownMenuItem onClick={() => openCard({ kind: 'employee', id: user.id })}>
                <UserRound data-icon="inline-start" />
                {ui.topbar.profile}
              </DropdownMenuItem>
            ) : null}
            {user ? (
              <DropdownMenuItem onClick={() => setSecurityDialogOpen(true)}>
                <KeyRound data-icon="inline-start" />
                {ui.auth.securityMenuLabel}
              </DropdownMenuItem>
            ) : null}
            {latestWhatsNewVersion ? (
              <DropdownMenuItem
                onClick={() => showWhatsNew(user?.id, latestWhatsNewVersion, 'manual')}
              >
                <CircleHelp data-icon="inline-start" />
                {ui.whatsNew.title}
                {unseenWhatsNew && (
                  <span
                    data-testid="whats-new-unseen"
                    aria-hidden="true"
                    className="ml-auto size-2 shrink-0 rounded-full bg-info"
                  />
                )}
              </DropdownMenuItem>
            ) : null}
            {canElevateAdmin || isAdminModeActive ? (
              <DropdownMenuItem
                onClick={() => {
                  if (isAdminModeActive) {
                    void disableAdminMode().catch(() => {
                      toast.error(ui.auth.fallbackError);
                    });
                  } else {
                    setAdminDialogOpen(true);
                  }
                }}
              >
                {isAdminModeActive ? (
                  <ShieldOff data-icon="inline-start" className="text-warning" />
                ) : (
                  <Shield data-icon="inline-start" />
                )}
                {isAdminModeActive ? ui.auth.adminModeMenuDisable : ui.auth.adminModeMenuEnable}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem onClick={() => void logout()}>
              <LogOut data-icon="inline-start" />
              {ui.topbar.logout}
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {adminDialogOpen ? (
        <Suspense fallback={null}>
          <AdminModeEnableDialog open={adminDialogOpen} onOpenChange={setAdminDialogOpen} />
        </Suspense>
      ) : null}
      <LazyAccountSecurityDialog open={securityDialogOpen} onOpenChange={setSecurityDialogOpen} />
    </>
  );
}
