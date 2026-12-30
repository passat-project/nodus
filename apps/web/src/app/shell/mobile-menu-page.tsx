import {
  BarChart3,
  BookOpen,
  BriefcaseBusiness,
  CalendarDays,
  CalendarOff,
  ChevronRight,
  CircleHelp,
  Download,
  KeyRound,
  LogOut,
  Moon,
  RefreshCw,
  Users,
} from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';
import { ui } from '@nodus/contracts';
import { Switch } from '@nodus/ui/components/switch';
import { cn } from '@nodus/ui/lib/utils';

import { LazyAccountSecurityDialog } from '../../features/auth/components/lazy-account-security-dialog.js';
import { LATEST_RELEASE_VERSION } from '../../features/whats-new/model/latest-release-version.js';
import { isUnseen, useWhatsNewStore } from '../../features/whats-new/model/whats-new-store.js';
import { useAbsenceCounters } from '../../shared/api/absence-counters.js';
import { absencesAvailable } from '../../shared/api/absences-available.js';
import { calendarAvailable } from '../../shared/api/calendar-available.js';
import { useCalendarCounters } from '../../shared/api/calendar-counters.js';
import { kbAvailable } from '../../shared/api/kb-available.js';
import { useModuleEnabled } from '../../shared/api/module-available.js';
import { reportsAvailableForModules } from '../../shared/api/reports-available.js';
import { useAuthStore } from '../../shared/auth-store.js';
import { PriorityCountBadge, hasAnyUnread } from '../../shared/chat/priority-count-badge.js';
import { isDesktopShell } from '../../shared/desktop/desktop-bridge.js';
import { isIosDevice, isStandalonePwa, usePwaInstallStore } from '../../shared/lib/pwa-install.js';
import { refreshPwa } from '../../shared/lib/pwa-service-worker.js';
import { PersonAvatarById } from '../../shared/ui/person-avatar.js';
import { WebPushToggle } from '../../shared/ui/web-push-toggle.js';
import { stripExitGuardFlags } from './mobile-history-stack.js';
import { useShellStore } from './shell-store.js';
import { useOpenCard } from './use-card-stack.js';

/**
 * Экран мобильной навигации («Меню», #1283):
 * - карточка текущего сотрудника с быстрым переходом в профиль;
 * - вторичные рабочие модули для телефона (База знаний, Сотрудники, Отсутствия,
 *   Контрагенты) — без дублей «Проекты» (во вкладке Задачи) и «NodusAI» (кнопка по центру);
 * - секция «Приложение» (Тёмная тема, Push-уведомления, Что нового, Обновить приложение, Установить на телефон, Выйти).
 */
export function MobileMenuPage() {
  const navigate = useNavigate();
  const openCard = useOpenCard();
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const theme = useShellStore((s) => s.theme);
  const toggleTheme = useShellStore((s) => s.toggleTheme);
  const [securityDialogOpen, setSecurityDialogOpen] = useState(false);

  const crmEnabled = useModuleEnabled('crm', 'crm');
  const kbEnabled = kbAvailable();
  const reportsEnabled = reportsAvailableForModules(user?.modules);
  const absencesEnabled = absencesAvailable();
  const calendarEnabled = calendarAvailable();
  const { data: calendarCounters } = useCalendarCounters();
  const { data: absenceCounters } = useAbsenceCounters();

  const latestWhatsNewVersion = LATEST_RELEASE_VERSION;
  const unseenWhatsNew = useWhatsNewStore((s) => isUnseen(s.seen, user?.id, latestWhatsNewVersion));
  const showWhatsNew = useWhatsNewStore((s) => s.show);

  const deferredPrompt = usePwaInstallStore((s) => s.deferredPrompt);
  const installed = usePwaInstallStore((s) => s.installed);
  const triggerInstall = usePwaInstallStore((s) => s.triggerInstall);
  const canInstallPwa =
    !isDesktopShell() && !installed && (Boolean(deferredPrompt) || isIosDevice());
  // Ручное обновление — только в установленном PWA: в браузере есть адресная строка.
  const canRefreshPwa = !isDesktopShell() && isStandalonePwa();

  const goTo = (to: string, search?: Record<string, unknown>) => {
    void navigate({
      to,
      search,
      state: (prev) => stripExitGuardFlags(prev),
    });
  };

  /** Открывает профиль текущего пользователя в стеке карточек. */
  const openOwnProfile = () => {
    if (!user) return;
    openCard({ kind: 'employee', id: user.id });
  };

  /** Запускает установку PWA (Android prompt или iOS инструкция). */
  const handleInstall = async () => {
    const result = await triggerInstall();
    if (result === 'accepted') {
      toast.success(ui.mobile.pwa.installedToast);
    }
  };

  const workItems = [
    calendarEnabled
      ? {
          id: 'calendar',
          icon: CalendarDays,
          label: ui.mobile.menu.calendar,
          onClick: () => goTo('/calendar', {}),
        }
      : null,
    kbEnabled
      ? {
          id: 'kb',
          icon: BookOpen,
          label: ui.mobile.menu.kb,
          onClick: () => goTo('/company/kb'),
        }
      : null,
    reportsEnabled
      ? {
          id: 'reports',
          icon: BarChart3,
          label: ui.mobile.menu.reports,
          onClick: () => goTo('/reports', {}),
        }
      : null,
    {
      id: 'employees',
      icon: Users,
      label: ui.mobile.menu.employees,
      onClick: () => goTo('/company', {}),
    },
    absencesEnabled
      ? {
          id: 'absences',
          icon: CalendarOff,
          label: ui.mobile.menu.absences,
          onClick: () => goTo('/company', { view: 'absences' }),
        }
      : null,
    crmEnabled
      ? {
          id: 'crm',
          icon: BriefcaseBusiness,
          label: ui.mobile.menu.crm,
          onClick: () => goTo('/crm'),
        }
      : null,
  ].filter((item): item is NonNullable<typeof item> => item !== null);

  return (
    <section aria-label={ui.mobile.menu.title} className="h-full overflow-y-auto">
      <div className="flex flex-col gap-5 px-4 pt-3 pb-5">
        {/* Центрированная карточка профиля текущего сотрудника (как в мобильном рефе) */}
        {user ? (
          <button
            type="button"
            onClick={openOwnProfile}
            className="flex w-full items-center gap-3 rounded-2xl bg-muted/55 px-4 py-3 text-left transition-colors active:bg-accent"
          >
            <PersonAvatarById
              userId={user.id}
              name={user.displayName}
              decorative
              className="size-12 shrink-0 text-lg ring-1 ring-border"
            />
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="flex max-w-full items-center gap-1 text-base font-semibold text-foreground">
                <span className="break-words">{user.displayName}</span>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </span>
              <span className="max-w-full truncate text-xs text-muted-foreground">
                {user.email || ui.mobile.menu.openProfile}
              </span>
            </div>
          </button>
        ) : null}

        {/* Рабочие разделы портала */}
        <section className="flex flex-col gap-1.5">
          <h3 className="px-1 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
            {ui.mobile.menu.sectionWork}
          </h3>
          <div className="overflow-hidden rounded-xl border border-border bg-card">
            {workItems.map((item, idx) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={item.onClick}
                  className={cn(
                    'flex min-h-12 w-full items-center gap-3 px-3.5 py-2.5 text-left text-sm font-medium text-foreground transition-colors active:bg-accent',
                    idx > 0 && 'border-t border-border',
                  )}
                >
                  <Icon className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                  <span className="min-w-0 flex-1">{item.label}</span>
                  {item.id === 'calendar' && hasAnyUnread(calendarCounters?.buckets) ? (
                    <PriorityCountBadge unread={calendarCounters?.buckets} size="sm" />
                  ) : null}
                  {item.id === 'absences' && hasAnyUnread(absenceCounters?.buckets) ? (
                    <PriorityCountBadge unread={absenceCounters?.buckets} size="sm" />
                  ) : null}
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground/70" />
                </button>
              );
            })}
          </div>
        </section>

        {/* Секция «Приложение» */}
        <section className="flex flex-col gap-1.5">
          <h3 className="px-1 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
            {ui.mobile.menu.sectionApp}
          </h3>
          <div className="overflow-hidden rounded-xl border border-border bg-card">
            {/* Переключатель тёмной темы (Switch 28×16 по канону) */}
            <div className="flex min-h-12 items-center gap-3 px-3.5 py-2.5">
              <Moon className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
              <label
                htmlFor="mobile-theme-switch"
                className="min-w-0 flex-1 cursor-pointer text-sm font-medium text-foreground"
              >
                {ui.mobile.menu.darkTheme}
              </label>
              <Switch
                id="mobile-theme-switch"
                checked={theme === 'dark'}
                onCheckedChange={() => toggleTheme()}
              />
            </div>

            {/* Push-уведомления на этом устройстве (скрыт, если WEB_PUSH_ENABLED=false, #1283) */}
            <WebPushToggle variant="menuRow" />

            {/* Безопасность: активные сессии и смена пароля (#2060) */}
            {user ? (
              <button
                type="button"
                onClick={() => setSecurityDialogOpen(true)}
                className="flex min-h-12 w-full items-center gap-3 border-t border-border px-3.5 py-2.5 text-left text-sm font-medium text-foreground transition-colors active:bg-accent"
              >
                <KeyRound className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                <span className="min-w-0 flex-1">{ui.auth.securityMenuLabel}</span>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground/70" />
              </button>
            ) : null}

            {/* Что нового */}
            {latestWhatsNewVersion ? (
              <button
                type="button"
                onClick={() => {
                  showWhatsNew(user?.id, latestWhatsNewVersion, 'manual');
                }}
                className="flex min-h-12 w-full items-center gap-3 border-t border-border px-3.5 py-2.5 text-left text-sm font-medium text-foreground transition-colors active:bg-accent"
              >
                <CircleHelp className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                <span className="min-w-0 flex-1">{ui.mobile.menu.whatsNew}</span>
                {unseenWhatsNew ? (
                  <span
                    data-testid="mobile-whats-new-unseen"
                    aria-hidden="true"
                    className="size-2 shrink-0 rounded-full bg-info"
                  />
                ) : null}
                <ChevronRight className="size-4 shrink-0 text-muted-foreground/70" />
              </button>
            ) : null}

            {/* Обновление установленного PWA (#1325) */}
            {canRefreshPwa ? (
              <button
                type="button"
                onClick={() => {
                  void refreshPwa();
                }}
                className="flex min-h-12 w-full items-center gap-3 border-t border-border px-3.5 py-2.5 text-left text-sm font-medium text-foreground transition-colors active:bg-accent"
              >
                <RefreshCw className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                <span className="min-w-0 flex-1">
                  <span className="block">{ui.mobile.menu.updateApp}</span>
                  <span className="block text-xs font-normal text-muted-foreground">
                    {ui.mobile.menu.updateAppHint}
                  </span>
                </span>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground/70" />
              </button>
            ) : null}

            {/* Установка на телефон (Android prompt / iOS инструкция) */}
            {canInstallPwa ? (
              <button
                type="button"
                onClick={() => void handleInstall()}
                className="flex min-h-12 w-full items-center gap-3 border-t border-border px-3.5 py-2.5 text-left text-sm font-medium text-primary transition-colors active:bg-accent"
              >
                <Download className="size-5 shrink-0 text-primary" strokeWidth={1.75} />
                <span className="min-w-0 flex-1">
                  <span className="block">{ui.mobile.menu.installApp}</span>
                  <span className="block text-xs font-normal text-muted-foreground">
                    {ui.mobile.menu.installAppHint}
                  </span>
                </span>
                <ChevronRight className="size-4 shrink-0 text-primary/70" />
              </button>
            ) : null}

            {/* Выйти */}
            <button
              type="button"
              onClick={() => {
                void logout();
              }}
              className="flex min-h-12 w-full items-center gap-3 border-t border-border px-3.5 py-2.5 text-left text-sm font-medium text-danger transition-colors active:bg-accent"
            >
              <LogOut className="size-5 shrink-0" strokeWidth={1.75} />
              <span className="min-w-0 flex-1">{ui.mobile.menu.logout}</span>
            </button>
          </div>
        </section>
      </div>
      <LazyAccountSecurityDialog open={securityDialogOpen} onOpenChange={setSecurityDialogOpen} />
    </section>
  );
}
