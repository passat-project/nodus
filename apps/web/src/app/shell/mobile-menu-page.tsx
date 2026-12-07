import {
  BookOpen,
  Bot,
  BriefcaseBusiness,
  CalendarOff,
  ChevronRight,
  CircleHelp,
  Download,
  FolderOpen,
  LogOut,
  Moon,
  Users,
} from 'lucide-react';
import { useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';
import { ui } from '@nodus/contracts';
import { Switch } from '@nodus/ui/components/switch';
import { cn } from '@nodus/ui/lib/utils';

import { useAssistantEnabled } from '../../features/assistant/model/use-assistant-enabled.js';
import { useAssistantStore } from '../../features/assistant/model/assistant-store.js';
import { LATEST_RELEASE } from '../../features/whats-new/model/releases.js';
import { isUnseen, useWhatsNewStore } from '../../features/whats-new/model/whats-new-store.js';
import { absencesAvailable } from '../../shared/api/absences-available.js';
import { kbAvailable } from '../../shared/api/kb-available.js';
import { useModuleEnabled } from '../../shared/api/module-available.js';
import { useAuthStore } from '../../shared/auth-store.js';
import { isDesktopShell } from '../../shared/desktop/desktop-bridge.js';
import { isIosDevice, usePwaInstallStore } from '../../shared/lib/pwa-install.js';
import { PersonAvatarById } from '../../shared/ui/person-avatar.js';
import { LogoIcon } from './logo-icon.js';
import { LogoWordmark } from './logo-wordmark.js';
import { useShellStore } from './shell-store.js';
import { useOpenCard } from './use-card-stack.js';

/**
 * Экран мобильной навигации («Меню», #1283):
 * - карточка текущего сотрудника с быстрым переходом в профиль;
 * - рабочие модули для телефона (Проекты, База знаний, Сотрудники, Отсутствия,
 *   Контрагенты, ИИ-ассистент) — без админки и конструкторов схем;
 * - секция «Приложение» (Тёмная тема, Что нового, Установить на телефон, Выйти).
 */
export function MobileMenuPage() {
  const navigate = useNavigate();
  const openCard = useOpenCard();
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const theme = useShellStore((s) => s.theme);
  const toggleTheme = useShellStore((s) => s.toggleTheme);

  const projectsEnabled = useModuleEnabled('projects', 'projects');
  const crmEnabled = useModuleEnabled('crm', 'crm');
  const assistantEnabled = useAssistantEnabled();
  const setAssistantOpen = useAssistantStore((s) => s.setOpen);
  const kbEnabled = kbAvailable();
  const absencesEnabled = absencesAvailable();

  const latestWhatsNew = LATEST_RELEASE;
  const unseenWhatsNew = useWhatsNewStore((s) =>
    isUnseen(s.seen, user?.id, latestWhatsNew?.version),
  );
  const showWhatsNew = useWhatsNewStore((s) => s.show);

  const deferredPrompt = usePwaInstallStore((s) => s.deferredPrompt);
  const installed = usePwaInstallStore((s) => s.installed);
  const triggerInstall = usePwaInstallStore((s) => s.triggerInstall);
  const canInstallPwa =
    !isDesktopShell() && !installed && (Boolean(deferredPrompt) || isIosDevice());

  const goTo = (to: string, search?: Record<string, unknown>) => {
    void navigate({ to, search });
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
    projectsEnabled
      ? {
          id: 'projects',
          icon: FolderOpen,
          label: ui.mobile.menu.projects,
          onClick: () => goTo('/projects'),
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
    assistantEnabled
      ? {
          id: 'assistant',
          icon: Bot,
          label: ui.mobile.menu.assistant,
          onClick: () => {
            setAssistantOpen(true);
          },
        }
      : null,
  ].filter((item): item is NonNullable<typeof item> => item !== null);

  return (
    <section aria-label={ui.mobile.menu.title} className="h-full overflow-y-auto">
      {/* Фирменный знак продукта — здесь, а не в шапке каждого раздела (#1283). */}
      <div className="flex items-center justify-center gap-2 pt-4 pb-1 text-foreground">
        <LogoIcon className="size-6 shrink-0 text-port" />
        <LogoWordmark className="text-lg tracking-[0.18em] uppercase" />
      </div>
      <div className="flex flex-col gap-5 px-4 pt-1 pb-5">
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

            {/* Что нового */}
            {latestWhatsNew ? (
              <button
                type="button"
                onClick={() => {
                  showWhatsNew(user?.id, latestWhatsNew.version, 'manual');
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
    </section>
  );
}
