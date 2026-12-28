import { useLayoutEffect } from 'react';
import { useRouterState } from '@tanstack/react-router';
import { Permission } from '@nodus/contracts';

import { HomeGreeting } from '../../features/home/components/home-greeting.js';
import { useAuthStore } from '../../shared/auth-store.js';
import { isDesktopShell } from '../../shared/desktop/desktop-bridge.js';
import { useAbsenceCounters } from '../../shared/api/absence-counters.js';
import { useCalendarCounters } from '../../shared/api/calendar-counters.js';
import { useLetterCounters } from '../../shared/api/letters-counters.js';
import { registriesAvailable } from '../../shared/api/registries-available.js';
import { useChatUnreadSummary } from '../../shared/chat/chat-queries.js';
import { useRegistryAccessSummary } from '../../shared/registries/api/registries-api.js';
import { CIRCUIT_REMEASURE } from './circuit-geometry.js';
import { GlobalUtilities } from './global-utilities.js';
import { navModuleForPath, visibleNavTabs } from './nav-registry.js';
import { TopBarTabs, type TopBarTabItem } from './top-bar-tabs.js';

/**
 * Топбар «инструмента»: моно-вкладки раздела с портом на оси ИЗ ЕДИНОГО
 * реестра (nav-registry), ФИКСИРОВАННЫЕ (вердикт владельца 15.09.2026:
 * верхние вкладки без кастомизации — персональный порядок и «Скрытое»
 * живут только в левой рейке); правой группой — глобальный «Умный поиск»
 * ЛУПОЙ (модель позднего Битрикс24: не конкурирует с локальным поиском
 * списков за глаза; Ctrl+K работает), кнопка ИИ-ассистента (#1021 —
 * вместо неработающей плашки «RU»), уведомления, тумблер темы. Профиль —
 * ВЕРХ служебной полосы за пределами мягкой рамы (ProfileMenu, план R3/R4).
 */
const NO_PERMISSIONS: readonly string[] = [];

export function TopBar() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const searchStr = useRouterState({ select: (s) => s.location.searchStr });
  // Оболочка (#1038): моно-вкладки получают «Открыть в новой вкладке»
  // (средний клик + ПКМ) — браузер живёт штатными вкладками браузера.
  const inShell = isDesktopShell();

  const { data: unread } = useChatUnreadSummary();
  const { data: letterCounters } = useLetterCounters();
  const { data: calendarCounters } = useCalendarCounters();
  const { data: absenceCounters } = useAbsenceCounters();
  const permissions = useAuthStore((s) => s.user?.permissions ?? NO_PERMISSIONS);
  // Подписка на список активных модулей: включение/выключение флагов (I10)
  // обновляет состав вкладок топбара (`absences`, `kb`, `registries`, `ai`).
  useAuthStore((s) => s.user?.modules);
  /** Единый 4-уровневый счётчик вкладки топбара для Мессенджера (#456), Корреспонденции (#1416) и Календаря (#1495). */
  const tabUnread = (moduleId: string | undefined, tabId: string) => {
    if (moduleId === 'chat' && unread) {
      if (tabId === 'chats') return unread.chats;
      if (tabId === 'projects') return unread.projects;
      return undefined;
    }
    if (moduleId === 'letters' && letterCounters) {
      if (tabId === 'new') return letterCounters.newBuckets;
      if (tabId === 'incoming') return letterCounters.incomingBuckets;
      if (tabId === 'outgoing') return letterCounters.outgoingBuckets;
      return undefined;
    }
    if (moduleId === 'calendar' && calendarCounters) {
      if (tabId === 'calendar') return calendarCounters.invitations;
      if (tabId === 'resources') return calendarCounters.requests;
      return undefined;
    }
    if (moduleId === 'company' && tabId === 'absences' && absenceCounters) {
      return absenceCounters.buckets;
    }
    return undefined;
  };

  const search = new URLSearchParams(searchStr);
  const module = navModuleForPath(pathname);
  const canManageWorkflows = permissions.includes(Permission.WORKFLOW_MANAGE);
  const { data: registryAccess } = useRegistryAccessSummary(
    module?.id === 'automation' && registriesAvailable() && !canManageWorkflows,
  );
  const rawTabs = module ? visibleNavTabs(module, permissions) : [];
  // Вкладка «Реестры» (#636): настройщик видит всегда, обычный сотрудник —
  // только если ему выдан просмотр хотя бы на один реестр.
  const tabs =
    module?.id === 'automation' && !canManageWorkflows && !registryAccess?.hasAnyAccess
      ? rawTabs.filter((tab) => tab.id !== 'registries')
      : rawTabs;
  // Вкладки топбара — search-параметры, а не маршрут: контур читает data-active
  // из DOM и о смене подмодуля сам не узнаёт (deps замера — только режимы).
  // Шлём перемер ПОСЛЕ коммита нового data-active (грамматика MessengerTabs),
  // иначе точка фокуса и вспышка застревают на прежнем подмодуле (баг #91).
  const tabItems: TopBarTabItem[] = tabs.map((tab) => ({
    tab,
    active: tab.isActive(search, permissions, pathname),
    unread: tabUnread(module?.id, tab.id),
  }));
  const activeTabId = tabItems.find((item) => item.active)?.tab.id ?? null;
  const unreadKey = unread
    ? `${unread.chats.urgent}:${unread.chats.important}:${unread.chats.normal}:${unread.chats.quiet}|${unread.projects.urgent}:${unread.projects.important}:${unread.projects.normal}:${unread.projects.quiet}`
    : '';
  const lettersBucketsKey = letterCounters
    ? `${letterCounters.newBuckets.important}:${letterCounters.newBuckets.normal}|${letterCounters.incomingBuckets.important}:${letterCounters.incomingBuckets.normal}:${letterCounters.incomingBuckets.quiet}|${letterCounters.outgoingBuckets.important}:${letterCounters.outgoingBuckets.normal}:${letterCounters.outgoingBuckets.quiet}`
    : '';
  const calendarBucketsKey = calendarCounters
    ? `${calendarCounters.invitations.important}:${calendarCounters.invitations.normal}|${calendarCounters.requests.important}:${calendarCounters.requests.normal}`
    : '';
  const absencesBucketsKey = absenceCounters
    ? `${absenceCounters.buckets.urgent}:${absenceCounters.buckets.important}:${absenceCounters.buckets.normal}:${absenceCounters.buckets.quiet}`
    : '';
  useLayoutEffect(() => {
    window.dispatchEvent(new Event(CIRCUIT_REMEASURE));
  }, [
    activeTabId,
    module?.id,
    unreadKey,
    lettersBucketsKey,
    calendarBucketsKey,
    absencesBucketsKey,
  ]);

  // Фон НЕ красим: топбар живёт ВНУТРИ мягкой рамы и наследует её «лист» —
  // собственная заливка bg-background прятала верхнюю ступень рамы
  // (вердикт владельца 12.09.2026: «верх мягкой карточки не виден из-за
  // чёрного хэдера»).
  return (
    <header data-topbar className="flex h-14 shrink-0 items-center gap-3 px-4">
      {!module || tabs.length === 0 ? (
        <nav className="flex h-full min-w-0 flex-1 items-center overflow-x-auto overflow-y-hidden">
          {/* Главная без вкладок: пустую полосу занимает приветствие — лента
              начинается выше (вердикт владельца 12.09.2026). «Настройки
              портала» (#558) — обычная страница с вкладками топбара
              («Файловые серверы», «Права доступа»), приветствие не нужно. */}
          <HomeGreeting />
        </nav>
      ) : (
        <TopBarTabs module={module} items={tabItems} search={search} inShell={inShell} />
      )}

      <div className="flex shrink-0 items-center justify-end">
        <GlobalUtilities surface="topbar" />
      </div>
    </header>
  );
}
