import { Search } from 'lucide-react';
import { lazy, Suspense } from 'react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { useAssistantEnabled } from '../../features/assistant/model/use-assistant-enabled.js';
import { useAssistantStore } from '../../features/assistant/model/assistant-store.js';
import { NotificationsBellButton } from '../../features/notifications/components/bell-button.js';
import { useSearchStore } from '../../features/search/model/search-store.js';
import { RunningTimerChip } from '../../features/tasks/components/running-timer-chip.js';
import { useModuleEnabled } from '../../shared/api/module-available.js';
import { hasTimerWidget, isDesktopShell } from '../../shared/desktop/desktop-bridge.js';
import { useAuthStore } from '../../shared/auth-store.js';
import { BotIcon } from '../../shared/ui/bot-icon.js';
import { DownloadAppButton } from './download-app-button.js';
import { PortalUpdatePlate } from './portal-update-plate.js';
import { ProfileMenu } from './profile-menu.js';
import { ThemeSwitcher } from './theme-switcher.js';

/** Ленивая загрузка пилюли режима администратора — не раздувает стартовый бандл (#2018). */
const AdminModePill = lazy(() =>
  import('./admin-mode-pill.js').then((module) => ({ default: module.AdminModePill })),
);

/**
 * Единая правая группа глобальных утилит портала (#1199): рендерится
 * одинаково в `TopBar` основной страницы и в шапке каждой открытой карточки
 * `SliderPanel`, чтобы при открытой задаче, проекте, письме или мессенджере
 * пользователь не терял доступ к таймеру, поиску, ИИ-ассистенту, теме,
 * Центру уведомлений и меню профиля.
 *
 * `surface === 'topbar'` дополнительно показывает браузерные системные
 * элементы («Портал обновился» и «Скачать приложение»); внутри карточек
 * остаются только компактные глобальные утилиты.
 */
export function GlobalUtilities({ surface }: { surface: 'topbar' | 'card' }) {
  const inShell = isDesktopShell();
  const openSearch = useSearchStore((s) => s.openSearch);
  const assistantOpen = useAssistantStore((s) => s.open);
  const setAssistantOpen = useAssistantStore((s) => s.setOpen);
  const assistantEnabled = useAssistantEnabled();
  const tasksEnabled = useModuleEnabled('tasks', 'tasks');
  const notificationsEnabled = useModuleEnabled('notifications', 'notifications');
  const isAdminModeActive = useAuthStore((s) => Boolean(s.user?.adminModeUntil));

  return (
    <div className="flex shrink-0 items-center justify-end gap-2">
      {/* Индикатор активного режима администратора в браузере (#2018) — в десктопе живёт в ShellPanel */}
      {surface === 'topbar' && !inShell && isAdminModeActive ? (
        <Suspense fallback={null}>
          <AdminModePill surface="topbar" />
        </Suspense>
      ) : null}

      {/* Идущий таймер учёта времени (#311) — скрыт при выключенном модуле задач (BIZ-15) */}
      {hasTimerWidget() || !tasksEnabled ? null : <RunningTimerChip />}

      {/* Плашка обновления и установка десктопа — только на основном топбаре в браузере */}
      {surface === 'topbar' ? <PortalUpdatePlate /> : null}

      {/* Глобальный «Умный поиск» (Ctrl+K) */}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        onClick={() => openSearch()}
        aria-label={`${ui.topbar.smartSearch} (${ui.topbar.searchHint})`}
        title={`${ui.topbar.smartSearch} (${ui.topbar.searchHint})`}
        className="text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <Search />
      </Button>

      {surface === 'topbar' && !inShell ? <DownloadAppButton /> : null}

      {/* ИИ-ассистент (Ctrl+J) — окно открывается слоем z-[60] поверх карточек */}
      {assistantEnabled ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={() => setAssistantOpen(!assistantOpen)}
          aria-label={assistantOpen ? ui.assistant.close : ui.assistant.openHint}
          title={assistantOpen ? ui.assistant.close : ui.assistant.openHint}
          aria-pressed={assistantOpen}
          className="text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <BotIcon />
        </Button>
      ) : null}

      {/* Переключатель темы и оформления (поповер + окно галереи) */}
      <ThemeSwitcher />

      {/* Колокольчик Центра уведомлений (#1199) — скрыт при выключенном модуле (BIZ-15) */}
      {notificationsEnabled ? <NotificationsBellButton /> : null}

      {/* Меню профиля и «Что нового» */}
      <ProfileMenu />
    </div>
  );
}
