import { Search } from 'lucide-react';
import { Link, useRouterState } from '@tanstack/react-router';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import { NotificationsBellButton } from '../../features/notifications/components/bell-button.js';
import { useSearchStore } from '../../features/search/model/search-store.js';
import { RunningTimerChip } from '../../features/tasks/components/running-timer-chip.js';
import { useLetterCounters } from '../../shared/api/letters-counters.js';
import { useModuleEnabled } from '../../shared/api/module-available.js';
import { useAuthStore } from '../../shared/auth-store.js';
import { TabUnreadBadge } from '../../shared/chat/tab-unread-badge.js';
import { LogoIcon } from './logo-icon.js';
import { navModuleForPath, visibleNavTabs, type NavTabDef } from './nav-registry.js';
import { PortalUpdatePlate } from './portal-update-plate.js';

const NO_PERMISSIONS: readonly string[] = [];

/** Вкладки, скрытые на мобильных экранах (админские матрицы прав, настройки чата,
 *  канбан-доска с 5 колонками и граф оргструктуры — для них на телефоне используются
 *  списки карточек или десктоп-заглушка при прямом переходе). */
const MOBILE_HIDDEN_TABS = new Set(['access', 'settings', 'kanban', 'structure']);

/**
 * Компактная мобильная верхняя шапка (`< 768px`, #1283):
 * - на Главной слева фирменный логотип `Nodus`, в разделах — заголовок модуля;
 * - одна точка входа в поиск портала; ассистент доступен в меню;
 * - под шапкой — однострочная полоса подвкладок раздела (если у раздела есть >1
 *   мобильных вкладок, кроме `/chat`, где пилюли вкладок встроены в список бесед).
 * Стабильность геометрии: одинаковый `font-medium` и `border-b-2` на активной и
 * неактивной вкладках (`Δx = 0px`, `Δh = 0px`), 0 обрезанных подписей.
 */
export function MobileTopBar({ onSearch }: { onSearch?: () => void }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const searchStr = useRouterState({ select: (s) => s.location.searchStr });
  const permissions = useAuthStore((s) => s.user?.permissions ?? NO_PERMISSIONS);
  // Подписка на фичефлаги модулей для динамического обновления вкладок.
  useAuthStore((s) => s.user?.modules);

  const openSearch = useSearchStore((s) => s.openSearch);
  const tasksEnabled = useModuleEnabled('tasks', 'tasks');
  const notificationsEnabled = useModuleEnabled('notifications', 'notifications');
  const { data: letterCounters } = useLetterCounters();

  const search = new URLSearchParams(searchStr);
  const module = navModuleForPath(pathname);
  const isHome = pathname === '/home' || pathname === '/';

  // Подвкладки показываем для разделов с несколькими рабочими режимами
  // (кроме `/chat`, где фильтры вкладок живут прямо в списке бесед, и кроме админки).
  const rawTabs: NavTabDef[] = module ? visibleNavTabs(module, permissions) : [];
  const mobileTabs =
    module?.id === 'letters' ? rawTabs.filter((tab) => !MOBILE_HIDDEN_TABS.has(tab.id)) : [];
  const title =
    pathname === '/menu'
      ? ui.mobile.menu.title
      : module?.id === 'company'
        ? rawTabs.find((tab) => tab.isActive(search, permissions, pathname))?.label
        : module?.id === 'crm'
          ? ui.mobile.menu.crm
          : module?.id === 'chat'
            ? ui.mobile.nav.chat
            : module?.label;

  /** Счётчик вкладки «Новые» в корреспонденции. */
  const tabBadge = (tabId: string): number => {
    if (module?.id === 'letters' && tabId === 'new') {
      return letterCounters?.newIncoming ?? 0;
    }
    return 0;
  };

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
            <Search className="size-5" />
          </Button>
          {notificationsEnabled ? <NotificationsBellButton className="size-11" /> : null}
        </div>
      </div>

      {mobileTabs.length > 1 && module ? (
        <nav
          aria-label={module.label}
          data-no-scrollbar
          className="flex items-center gap-1 overflow-x-auto px-3"
        >
          {mobileTabs.map((tab) => {
            const active = tab.isActive(search, permissions, pathname);
            return (
              <Link
                key={tab.id}
                to={tab.to ?? module.to}
                search={tab.search}
                data-active={active ? 'true' : undefined}
                className={cn(
                  'relative flex h-11 shrink-0 items-center gap-1.5 border-b-2 px-2.5 text-sm font-medium whitespace-nowrap transition-colors',
                  active
                    ? 'border-primary text-foreground'
                    : 'border-transparent text-muted-foreground hover:text-foreground',
                )}
              >
                <span>{tab.label}</span>
                <TabUnreadBadge count={tabBadge(tab.id)} />
              </Link>
            );
          })}
        </nav>
      ) : null}
    </header>
  );
}
