import { Search } from 'lucide-react';
import { useRouterState } from '@tanstack/react-router';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { NotificationsBellButton } from '../../features/notifications/components/bell-button.js';
import { useSearchStore } from '../../features/search/model/search-store.js';
import { RunningTimerChip } from '../../features/tasks/components/running-timer-chip.js';
import { useModuleEnabled } from '../../shared/api/module-available.js';
import { useAuthStore } from '../../shared/auth-store.js';
import { LogoIcon } from './logo-icon.js';
import { navModuleForPath, visibleNavTabs, type NavTabDef } from './nav-registry.js';
import { PortalUpdatePlate } from './portal-update-plate.js';

const NO_PERMISSIONS: readonly string[] = [];

/**
 * Компактная мобильная верхняя шапка (`< 768px`, #1283):
 * - на Главной слева фирменный логотип `Nodus`, в разделах — заголовок модуля;
 * - одна точка входа в поиск портала; ассистент доступен в меню;
 * - подвкладки разделов (`/chat`, `/letters`) живут в собственном бесшовном
 *   `MobileTabPager` внутри страницы, чтобы свайпы были 60fps с двумя панелями.
 */
export function MobileTopBar({ onSearch }: { onSearch?: () => void }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const searchStr = useRouterState({ select: (s) => s.location.searchStr });
  const permissions = useAuthStore((s) => s.user?.permissions ?? NO_PERMISSIONS);
  // Подписка на фичефлаги модулей для динамического обновления заголовка.
  useAuthStore((s) => s.user?.modules);

  const openSearch = useSearchStore((s) => s.openSearch);
  const tasksEnabled = useModuleEnabled('tasks', 'tasks');
  const projectsEnabled = useModuleEnabled('projects', 'projects');
  const notificationsEnabled = useModuleEnabled('notifications', 'notifications');

  const search = new URLSearchParams(searchStr);
  const module = navModuleForPath(pathname);
  const isHome = pathname === '/home' || pathname === '/';

  const rawTabs: NavTabDef[] = module ? visibleNavTabs(module, permissions) : [];
  const title =
    pathname === '/menu'
      ? ui.mobile.menu.title
      : (module?.id === 'tasks' && projectsEnabled) || (module?.id === 'projects' && tasksEnabled)
        ? ui.mobile.nav.tasksAndProjects
        : module?.id === 'company'
          ? rawTabs.find((tab) => tab.isActive(search, permissions, pathname))?.label
          : module?.id === 'crm'
            ? ui.mobile.menu.crm
            : module?.id === 'chat'
              ? ui.mobile.nav.chat
              : module?.label;

  return (
    <header data-mobile-topbar="" className="shrink-0 bg-card">
      <div className="flex h-14 items-center gap-2 px-3">
        {isHome ? (
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <LogoIcon className="size-6 shrink-0 text-port" />
            <span className="text-base font-semibold tracking-tight text-foreground">
              {ui.auth.title}
            </span>
          </div>
        ) : (
          <h1 className="min-w-0 flex-1 truncate text-lg font-semibold tracking-tight text-foreground">
            {title ?? ui.auth.title}
          </h1>
        )}

        <div className="flex shrink-0 items-center gap-0.5">
          {tasksEnabled ? <RunningTimerChip /> : null}
          <PortalUpdatePlate />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onSearch ?? (() => openSearch(true))}
            aria-label={ui.topbar.smartSearch}
            className="size-11 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            {/* Лупа и колокольчик — один размер 20px и одна толщина линии 1.75 (#1283). */}
            <Search className="size-5" strokeWidth={1.75} />
          </Button>
          {notificationsEnabled ? (
            <NotificationsBellButton className="size-11" iconClassName="size-5" />
          ) : null}
        </div>
      </div>
    </header>
  );
}
