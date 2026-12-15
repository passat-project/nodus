import { useState } from 'react';
import {
  ArrowUpDown,
  ChevronsLeft,
  ChevronsRight,
  RotateCcw,
  Settings2,
  SlidersHorizontal,
} from 'lucide-react';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { Permission, totalUnreadBuckets, ui, type UnreadBuckets } from '@nodus/contracts';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { cn } from '@nodus/ui/lib/utils';

import { useAbsenceCounters } from '../../shared/api/absence-counters.js';
import { useCalendarCounters } from '../../shared/api/calendar-counters.js';
import { useLetterCounters } from '../../shared/api/letters-counters.js';
import { useProjectCounters } from '../../shared/api/projects-counters.js';
import { useTaskCounters } from '../../shared/api/tasks-counters.js';
import { useChatUnreadSummary } from '../../shared/chat/chat-queries.js';
import { useAuthStore } from '../../shared/auth-store.js';
import { CIRCUIT_REMEASURE } from './circuit-geometry.js';
import { RAIL_MODULES, type NavModuleDef } from './nav-registry.js';
import { RailCustomizeMode } from './node-rail-customize.js';
import {
  HIDDEN_SENTINEL,
  HiddenDividerRow,
  PORT,
  RailPort,
  RailRowLink,
  ShowHiddenToggle,
} from './node-rail-rows.js';
import { resolveHidden, resolveOrder } from './ui-prefs.js';
import { useUiPrefsStore } from '../../shared/preferences/ui-prefs-store.js';
import { uiPx } from '../../shared/ui/ui-scale.js';
import { useShellStore } from './shell-store.js';
import { LogoIcon } from './logo-icon.js';
import { LogoWordmark } from './logo-wordmark.js';
import { UrgentRailGradient } from './urgent-rail-gradient.js';

/** Ось шины в px от левого края рейки (импортируется circuit-geometry). */
export const RAIL_TRUNK_X = uiPx(24);
/** Радиус порта — конец отвода магистрали прячется ПОД кромку круга. */
export const MODULE_PORT_R = PORT / 2;

/**
 * Левая рейка модулей как магистраль графа (реф node-based UI): хребет
 * со скруглёнными отводами к портам; активные отвод и порт светятся.
 *
 * ПЕРСОНАЛЬНЫЙ ПОРЯДОК (концепт #4, вердикты владельца 15.09.2026): секций
 * «Работа»/«Общение» нет — плоский список личный ?? системный.
 * Модуль «НАСТРОЙКИ» прибит ВНИЗУ рейки (модель Битрикс24) — контекстное
 * меню: «Изменить порядок» (режим dnd с НЕПОДВИЖНЫМ сепаратором «— Скрытое
 * —»: перетащил модуль за сепаратор = скрыл; минимум один видимый),
 * «Вернуть по умолчанию»; у держателя права `portal.settings.manage` первым
 * пунктом — «Настройки портала» (#558, страница `/settings`). Скрытые модули в
 * обычном режиме — под «Показать всё ▾» внизу списка; раскрытие живёт до
 * любого действия (навигация сворачивает). Первый ВИДИМЫЙ модуль —
 * стартовый экран приложения (переадресация «/», router.tsx).
 */
export function NodeRail() {
  const collapsed = useShellStore((s) => s.menuCollapsed);
  const toggle = useShellStore((s) => s.toggleMenu);
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const { data: unreadSummary } = useChatUnreadSummary();
  const { data: letterCounters } = useLetterCounters();
  const { data: taskCounters } = useTaskCounters();
  const { data: projectCounters } = useProjectCounters();
  const { data: calendarCounters } = useCalendarCounters();
  const { data: absenceCounters } = useAbsenceCounters();

  const personal = useUiPrefsStore((s) => s.personal);
  const applyNav = useUiPrefsStore((s) => s.applyNav);
  const resetPersonal = useUiPrefsStore((s) => s.resetPersonal);

  const canOpenSettings = useAuthStore(
    (s) => s.user?.permissions.includes(Permission.PORTAL_SETTINGS_MANAGE) ?? false,
  );
  const activeModules = useAuthStore((s) => s.user?.modules);
  const settingsActive = pathname === '/settings' || pathname.startsWith('/settings/');

  // Фильтруем модули рейки по активным фичефлагам пользователя (I10, #1208).
  const enabledRailModules = RAIL_MODULES.filter((m) => !m.enabled || m.enabled(activeModules));
  const ids = enabledRailModules.map((m) => m.id);
  const order = resolveOrder(ids, personal.navOrder);
  const hidden = resolveHidden(ids, personal.navHidden);
  const byId = (id: string) => enabledRailModules.find((m) => m.id === id);
  const defined = (m: NavModuleDef | undefined): m is NavModuleDef => m !== undefined;
  const visibleModules = order
    .filter((id) => !hidden.includes(id))
    .map(byId)
    .filter(defined);
  const hiddenModules = order
    .filter((id) => hidden.includes(id))
    .map(byId)
    .filter(defined);

  // Режим настройки (node-rail-customize.tsx): черновик собирается на старте.
  const [customizing, setCustomizing] = useState(false);
  // «Показать всё ▾» — раскрытые скрытые модули в обычном режиме; после
  // любого действия (навигация) сворачивается обратно (модель Битрикс24).
  // Рендер-тайм сброс по смене пути (канон React, аудит #45).
  const [showHidden, setShowHidden] = useState(false);
  const [prevPath, setPrevPath] = useState(pathname);
  if (prevPath !== pathname) {
    setPrevPath(pathname);
    setShowHidden(false);
  }

  const badges = (m: NavModuleDef): number | undefined => {
    // Число для режима настройки порядка рейки (в обычном режиме рисуется PriorityCountBadge).
    if (m.badge === 'tasks') {
      const n = totalUnreadBuckets(taskCounters?.buckets);
      return n || undefined;
    }
    if (m.badge === 'letters') {
      const n = totalUnreadBuckets(letterCounters?.buckets);
      return n || undefined;
    }
    if (m.badge === 'projects') {
      const n = totalUnreadBuckets(projectCounters?.buckets);
      return n || undefined;
    }
    if (m.badge === 'chat') {
      const n = totalUnreadBuckets(unreadSummary?.total);
      return n || undefined;
    }
    if (m.badge === 'calendar') {
      const n = totalUnreadBuckets(calendarCounters?.buckets);
      return n || undefined;
    }
    if (m.badge === 'company') {
      const n = totalUnreadBuckets(absenceCounters?.buckets);
      return n || undefined;
    }
    return undefined;
  };
  /** Единый 4-уровневый счётчик `UnreadBuckets` на левой рейке для всех рабочих модулей (#1416, #1485). */
  const unreadOf = (m: NavModuleDef): UnreadBuckets | undefined => {
    if (m.badge === 'chat') return unreadSummary?.total;
    if (m.badge === 'tasks') return taskCounters?.buckets;
    if (m.badge === 'letters') return letterCounters?.buckets;
    if (m.badge === 'projects') return projectCounters?.buckets;
    if (m.badge === 'calendar') return calendarCounters?.buckets;
    if (m.badge === 'company') return absenceCounters?.buckets;
    return undefined;
  };
  // Монтируем SVG-градиент с бесконечной SMIL-анимацией только пока есть хотя бы один
  // отображаемый срочный модуль — при urgent === 0 не крутим таймлайн вхолостую (#1566).
  const hasUrgent =
    visibleModules.some((m) => (unreadOf(m)?.urgent ?? 0) > 0) ||
    (showHidden && hiddenModules.some((m) => (unreadOf(m)?.urgent ?? 0) > 0));

  const isActive = (m: NavModuleDef) => (m.exact ? pathname === m.to : pathname.startsWith(m.to));
  const remeasure = () => window.dispatchEvent(new Event(CIRCUIT_REMEASURE));

  const startCustomize = () => {
    if (collapsed) toggle();
    setCustomizing(true);
    remeasure();
  };
  // Отмена: порядок откатывается вместе с КОНТУРОМ — без перемера линия
  // оставалась от черновика (баг-вердикт 15.09.2026: «модуль вернулся,
  // связь изменилась»); rAF-перемер читает DOM уже после коммита React.
  const cancelCustomize = () => {
    setCustomizing(false);
    remeasure();
  };

  return (
    <aside
      data-rail
      className={cn(
        'relative flex h-full shrink-0 flex-col overflow-hidden bg-sidebar text-sidebar-foreground',
        'transition-[width] duration-300 ease-[cubic-bezier(0.4,0,0.2,1)]',
        collapsed && !customizing ? 'w-16' : 'w-60',
      )}
    >
      {/* Скрытый SVG-градиент для бесшовного перелива иконки и молнии срочного модуля (#1566). */}
      {hasUrgent ? <UrgentRailGradient /> : null}

      {/* pt-4: содержимое сидит на одной горизонтали с топбаром — тот
          начинается на 8px ниже (mt-2 мягкой рамы), и без компенсации низ
          вордмарка висит выше базовой линии приветствия (#269). */}
      <div
        className={cn(
          'flex h-14 shrink-0 items-center justify-center px-4 pt-4',
          'transition-[gap] duration-300 ease-[cubic-bezier(0.4,0,0.2,1)]',
          collapsed && !customizing ? 'gap-0 px-0' : 'gap-2.5',
        )}
      >
        <span data-logo-port className="flex shrink-0">
          <LogoIcon className="size-9 text-foreground" />
        </span>
        <span
          className={cn(
            'overflow-hidden whitespace-nowrap transition-[max-width,opacity] duration-300 ease-[cubic-bezier(0.4,0,0.2,1)]',
            collapsed && !customizing ? 'max-w-0 opacity-0' : 'max-w-44 opacity-100',
          )}
        >
          <LogoWordmark className="text-xl tracking-[0.18em] text-foreground uppercase" />
        </span>
      </div>

      {/* Якорь узла бокового шва схлопнутой рейки (канон — в git-истории).
          Задаёт ТОЛЬКО X: вертикаль узла = ось шапки (mt-2 + h-14 = 4rem) —
          контур читает её из топбара, а не из этого якоря (#851). Нижняя
          кромка якоря ложится на ось при любом UI-масштабе. */}
      {collapsed && !customizing && (
        <span
          data-left-node
          aria-hidden
          className="absolute top-[calc(4rem_-_1px)] -right-[0.53125rem] size-px"
        />
      )}

      <nav className="flex flex-1 flex-col gap-0.5 overflow-y-auto py-3">
        {customizing ? (
          <RailCustomizeMode
            initialDraft={[
              ...visibleModules.map((m) => m.id),
              HIDDEN_SENTINEL,
              ...hiddenModules.map((m) => m.id),
            ]}
            badges={badges}
            isActive={isActive}
            byId={byId}
            onApply={(order, hidden) => {
              applyNav(order, hidden);
              setCustomizing(false);
              remeasure();
            }}
            onCancel={cancelCustomize}
          />
        ) : (
          <div className="relative flex flex-col gap-0.5">
            {visibleModules.map((m) => (
              <RailRowLink
                key={m.id}
                module={m}
                collapsed={collapsed}
                active={isActive(m)}
                badge={badges(m)}
                unread={unreadOf(m)}
              />
            ))}
            {!collapsed &&
              visibleModules.map((m, i) => (
                <RailPort key={m.id} module={m} index={i} active={isActive(m)} />
              ))}
            {/* Скрытые модули: «Показать всё ▾» → сепаратор «— Скрытое —» +
                ссылки (без портов — временный просмотр, Битрикс24). */}
            {hiddenModules.length > 0 && !collapsed ? (
              <>
                <ShowHiddenToggle expanded={showHidden} onToggle={() => setShowHidden((v) => !v)} />
                {showHidden ? (
                  <>
                    <HiddenDividerRow />
                    {hiddenModules.map((m) => (
                      <RailRowLink
                        key={m.id}
                        module={m}
                        collapsed={collapsed}
                        active={isActive(m)}
                        badge={badges(m)}
                        unread={unreadOf(m)}
                      />
                    ))}
                  </>
                ) : null}
              </>
            ) : null}

            {/* «Настройки» — ТЕХНИЧЕСКАЯ команда сразу после списка (вердикт
                владельца 15.09.2026, модель Битрикс24): не участвует в
                порядке, отступ сверху больше обычного (mt-2) — читается как
                команда, не модуль; меню — НАД кнопкой у её левого края. */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={ui.nav.settings}
                  className={cn(
                    'relative mt-2 flex h-8 shrink-0 items-center overflow-hidden rounded-md text-sm font-medium',
                    settingsActive
                      ? 'bg-sidebar-accent text-sidebar-foreground'
                      : 'text-sidebar-foreground/65 hover:bg-sidebar-accent/70 hover:text-sidebar-foreground',
                    collapsed ? 'mx-3 justify-center' : 'mr-2.5 ml-[3.25rem] gap-2.5 pl-2',
                  )}
                >
                  <Settings2 className="size-[1.125rem] shrink-0" strokeWidth={1.75} />
                  {collapsed ? null : ui.nav.settings}
                </button>
              </DropdownMenuTrigger>
              {/* #132: ширина ПО ВНУТРЕННОСТЬ рейки (w-48 при отступе кнопки
                  ml-[3.25rem] ≈ до края w-60) — длинные подписи не рвём. */}
              <DropdownMenuContent side="bottom" align="start" className="w-48">
                {canOpenSettings ? (
                  <DropdownMenuItem onSelect={() => void navigate({ to: '/settings' })}>
                    <SlidersHorizontal className="size-4" />
                    {ui.portalSettings.title}
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem onSelect={startCustomize}>
                  <ArrowUpDown className="size-4" />
                  {ui.nav.editOrder}
                </DropdownMenuItem>
                {personal.navOrder !== undefined || personal.navHidden !== undefined ? (
                  <DropdownMenuItem
                    onSelect={() => {
                      resetPersonal();
                      remeasure();
                    }}
                  >
                    <RotateCcw className="size-4" />
                    {ui.nav.resetDefault}
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </nav>

      {/* Подвал — только сворачивание рейки (подтверждение режима настройки
          живёт инлайн после списка, на месте ряда «Настройки»). */}
      <div className="flex shrink-0 p-2">
        <button
          type="button"
          onClick={toggle}
          aria-label={collapsed ? ui.nav.expand : ui.nav.collapse}
          className="flex h-8 flex-1 items-center justify-center rounded-md text-sidebar-foreground/50 hover:bg-sidebar-accent/70 hover:text-sidebar-foreground"
        >
          {collapsed ? <ChevronsRight className="size-4" /> : <ChevronsLeft className="size-4" />}
        </button>
      </div>
    </aside>
  );
}
