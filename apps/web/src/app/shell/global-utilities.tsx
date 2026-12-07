import { Moon, Search, Sun } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { useAssistantEnabled } from '../../features/assistant/model/use-assistant-enabled.js';
import { useAssistantStore } from '../../features/assistant/model/assistant-store.js';
import { NotificationsBellButton } from '../../features/notifications/components/bell-button.js';
import { useSearchStore } from '../../features/search/model/search-store.js';
import { RunningTimerChip } from '../../features/tasks/components/running-timer-chip.js';
import { useModuleEnabled } from '../../shared/api/module-available.js';
import { hasTimerWidget, isDesktopShell } from '../../shared/desktop/desktop-bridge.js';
import { BotIcon } from '../../shared/ui/bot-icon.js';
import { DownloadAppButton } from './download-app-button.js';
import { PortalUpdatePlate } from './portal-update-plate.js';
import { ProfileMenu } from './profile-menu.js';
import { useShellStore } from './shell-store.js';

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
  const theme = useShellStore((s) => s.theme);
  const toggleTheme = useShellStore((s) => s.toggleTheme);
  const openSearch = useSearchStore((s) => s.openSearch);
  const assistantOpen = useAssistantStore((s) => s.open);
  const setAssistantOpen = useAssistantStore((s) => s.setOpen);
  const assistantEnabled = useAssistantEnabled();
  const tasksEnabled = useModuleEnabled('tasks', 'tasks');
  const notificationsEnabled = useModuleEnabled('notifications', 'notifications');

  return (
    <div className="flex shrink-0 items-center justify-end gap-2">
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

      {/* Переключатель светлой и тёмной темы */}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        onClick={toggleTheme}
        aria-label={theme === 'dark' ? ui.topbar.themeToLight : ui.topbar.themeToDark}
        title={theme === 'dark' ? ui.topbar.themeToLight : ui.topbar.themeToDark}
        className="text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <span key={theme} className="flex animate-in duration-300 fade-in zoom-in-95">
          {theme === 'dark' ? <Moon /> : <Sun />}
        </span>
      </Button>

      {/* Колокольчик Центра уведомлений (#1199) — скрыт при выключенном модуле (BIZ-15) */}
      {notificationsEnabled ? <NotificationsBellButton /> : null}

      {/* Меню профиля и «Что нового» */}
      <ProfileMenu />
    </div>
  );
}
