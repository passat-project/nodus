import { useEffect, useRef } from 'react';
import { ListTodo, Mail, MessageSquare } from 'lucide-react';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { addUnreadBuckets, EMPTY_UNREAD_BUCKETS, ui, type UnreadBuckets } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { useAssistantStore } from '../../features/assistant/model/assistant-store.js';
import { useAssistantEnabled } from '../../features/assistant/model/use-assistant-enabled.js';
import { useLetterCounters } from '../../shared/api/letters-counters.js';
import { useModuleEnabled } from '../../shared/api/module-available.js';
import { useProjectCounters } from '../../shared/api/projects-counters.js';
import { useTaskCounters } from '../../shared/api/tasks-counters.js';
import { useAuthStore } from '../../shared/auth-store.js';
import { useChatUnreadSummary } from '../../shared/chat/chat-queries.js';
import { PriorityCountBadge, hasAnyUnread } from '../../shared/chat/priority-count-badge.js';
import { BotIcon } from '../../shared/ui/bot-icon.js';
import { PersonAvatarById } from '../../shared/ui/person-avatar.js';

/** Вторичные маршруты подсвечивают вкладку «Меню». */
const SECONDARY_PREFIXES = ['/company', '/crm', '/automation', '/settings'];

/**
 * Плавно прокручивает активный скролл-контейнер страницы в начало при повторном
 * нажатии на уже активную вкладку нижней навигации.
 */
function scrollActiveContentToTop(): void {
  const root = document.getElementById('content');
  if (!root) return;
  const candidates = [root, ...Array.from(root.querySelectorAll<HTMLElement>('*'))];
  for (const el of candidates) {
    if (el.scrollTop > 0) {
      el.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
  }
}

/**
 * Мобильная нижняя панель навигации в зоне большого пальца (5 пунктов, #1283):
 * Задачи (бейдж) · Письма (бейдж) · Nodus (ИИ по центру) · Чаты (бейдж) · Меню (аватар).
 * Страница «Главная» на телефоне отключена — старт сразу в «Чатах».
 * - Учитывает `safe-area-inset-bottom` (минимум 4px).
 * - При открытой клавиатуре прячется через `html[data-keyboard-open] [data-mobile-bottom-nav]`.
 * - Одинаковый `font-medium` в активном/неактивном состояниях (`Δx = 0px`, `Δh = 0px`),
 *   зона касания каждой вкладки ≥ `44×44 px`, 0 обрезанных подписей на `360px`.
 */
export function MobileBottomNav() {
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const menuOpen = pathname === '/menu';
  const assistantEnabled = useAssistantEnabled();
  const assistantOpen = useAssistantStore((s) => s.open);
  const setAssistantOpen = useAssistantStore((s) => s.setOpen);
  const hasCards = useRouterState({
    select: (s) => Boolean((s.location.search as { cards?: unknown } | undefined)?.cards),
  });
  const navRef = useRef<HTMLElement>(null);
  // Высота меню — для карточек: они парят над ним, а не накрывают его (#1283).
  // При открытой клавиатуре панель скрывается через display:none (offsetHeight === 0):
  // не затираем замеренную высоту нулём, иначе карточка прыгает при закрытии клавиатуры.
  useEffect(() => {
    const el = navRef.current;
    if (!el) return;
    const root = document.documentElement;
    const sync = () => {
      if (el.offsetHeight > 0) {
        root.style.setProperty('--mobile-nav-measured', `${el.offsetHeight}px`);
      }
    };
    sync();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(sync);
    observer?.observe(el);
    return () => {
      observer?.disconnect();
      root.style.removeProperty('--mobile-nav-measured');
    };
  }, []);
  const user = useAuthStore((s) => s.user);
  const tasksEnabled = useModuleEnabled('tasks', 'tasks');
  const projectsEnabled = useModuleEnabled('projects', 'projects');
  const lettersEnabled = useModuleEnabled('correspondence', 'letters');
  const chatEnabled = useModuleEnabled('chat', 'chat');

  const { data: taskCounters } = useTaskCounters();
  const { data: projectCounters } = useProjectCounters();
  const { data: letterCounters } = useLetterCounters();
  const { data: chatUnread } = useChatUnreadSummary();

  // На мобильном «Задачи» и «Проекты» живут под одной кнопкой — складываем оба счётчика (#1416).
  const tasksAndProjectsUnread = addUnreadBuckets(
    tasksEnabled ? (taskCounters?.buckets ?? EMPTY_UNREAD_BUCKETS) : EMPTY_UNREAD_BUCKETS,
    projectsEnabled ? (projectCounters?.buckets ?? EMPTY_UNREAD_BUCKETS) : EMPTY_UNREAD_BUCKETS,
  );

  const isSecondaryRoute = SECONDARY_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );

  type NavRouteItem = {
    id: string;
    to: '/tasks' | '/letters' | '/chat';
    label: string;
    icon: typeof ListTodo;
    active: boolean;
    unread?: UnreadBuckets;
    visible: boolean;
  };

  const leftItems: NavRouteItem[] = [
    {
      id: 'tasks',
      to: '/tasks' as const,
      label: ui.mobile.nav.tasks,
      icon: ListTodo,
      active:
        !assistantOpen &&
        !menuOpen &&
        (pathname === '/tasks' ||
          pathname.startsWith('/tasks/') ||
          pathname === '/projects' ||
          pathname.startsWith('/projects/')),
      unread: tasksAndProjectsUnread,
      visible: tasksEnabled || projectsEnabled,
    },
    {
      id: 'letters',
      to: '/letters' as const,
      label: ui.mobile.nav.letters,
      icon: Mail,
      active:
        !assistantOpen &&
        !menuOpen &&
        (pathname === '/letters' || pathname.startsWith('/letters/')),
      unread: letterCounters?.buckets,
      visible: lettersEnabled,
    },
  ].filter((item) => item.visible);

  const rightItems: NavRouteItem[] = [
    {
      id: 'chat',
      to: '/chat' as const,
      label: ui.mobile.nav.chat,
      icon: MessageSquare,
      active:
        !assistantOpen && !menuOpen && (pathname === '/chat' || pathname.startsWith('/chat/')),
      unread: chatUnread?.total,
      visible: chatEnabled,
    },
  ].filter((item) => item.visible);

  const menuActive = !assistantOpen && (menuOpen || isSecondaryRoute);

  const renderRouteButton = (item: NavRouteItem) => {
    const Icon = item.icon;
    return (
      <button
        key={item.id}
        type="button"
        aria-current={item.active ? 'page' : undefined}
        onClick={() => {
          if (assistantOpen) {
            setAssistantOpen(false);
            if (pathname === item.to && !hasCards) return;
          }
          // Открытая карточка закрывается тапом по своему же разделу.
          if (item.active && pathname === item.to && !hasCards) {
            scrollActiveContentToTop();
            return;
          }
          void navigate({ to: item.to });
        }}
        className={cn(
          'relative flex min-h-[62px] min-w-0 flex-1 flex-col items-center justify-center gap-1 px-1 transition-colors',
          item.active ? 'text-primary' : 'text-muted-foreground hover:text-foreground',
        )}
      >
        <span className="relative flex size-7 items-center justify-center">
          <Icon aria-hidden className="size-[26px]" strokeWidth={item.active ? 2.1 : 1.8} />
          {hasAnyUnread(item.unread) ? (
            <PriorityCountBadge
              unread={item.unread}
              size="xs"
              className="absolute top-0 left-full ml-px"
            />
          ) : null}
        </span>
        <span className="text-[13px] leading-tight font-medium whitespace-nowrap">
          {item.label}
        </span>
      </button>
    );
  };

  return (
    <nav
      ref={navRef}
      data-mobile-bottom-nav=""
      aria-label={ui.mobile.nav.ariaLabel}
      // Прозрачный фон (#1283): кнопки-модули лежат прямо на общем фоне `bg-background`
      // периметра — непрозрачная заливка обрубала бы мягкую тень `frame-shadow` островка
      // резкой горизонтальной линией, создавая видимость отдельного прямоугольника.
      className="z-40 flex shrink-0 items-stretch bg-transparent pb-[max(env(safe-area-inset-bottom,0px),4px)]"
    >
      {leftItems.map(renderRouteButton)}

      {/* Центральная кнопка ИИ-ассистента «Nodus» (#1283): открывает отдельное плавающее окно */}
      {assistantEnabled ? (
        <button
          type="button"
          aria-current={assistantOpen ? 'page' : undefined}
          onClick={() => setAssistantOpen(!assistantOpen)}
          className={cn(
            'relative flex min-h-[62px] min-w-0 flex-1 flex-col items-center justify-center gap-1 px-1 transition-colors',
            assistantOpen ? 'text-primary' : 'text-muted-foreground hover:text-foreground',
          )}
        >
          <span className="relative flex size-7 items-center justify-center">
            <BotIcon aria-hidden className="size-[26px]" strokeWidth={assistantOpen ? 2.1 : 1.8} />
          </span>
          <span className="text-[13px] leading-tight font-medium whitespace-nowrap">
            {ui.mobile.nav.nodus}
          </span>
        </button>
      ) : null}

      {rightItems.map(renderRouteButton)}

      <button
        type="button"
        aria-current={menuActive ? 'page' : undefined}
        onClick={() => {
          if (assistantOpen) {
            setAssistantOpen(false);
            if (menuOpen && !hasCards) return;
          }
          if (menuOpen && !hasCards) scrollActiveContentToTop();
          else void navigate({ to: '/menu' });
        }}
        className={cn(
          'relative flex min-h-[62px] min-w-0 flex-1 flex-col items-center justify-center gap-1 px-1 transition-colors',
          menuActive ? 'text-primary' : 'text-muted-foreground hover:text-foreground',
        )}
      >
        <span className="flex size-7 items-center justify-center">
          <PersonAvatarById
            userId={user?.id}
            name={user?.displayName ?? ''}
            decorative
            className={cn(
              'size-[26px] shrink-0',
              menuActive ? 'ring-2 ring-primary' : 'ring-1 ring-border',
            )}
          />
        </span>
        <span className="text-[13px] leading-tight font-medium whitespace-nowrap">
          {ui.mobile.nav.menu}
        </span>
      </button>
    </nav>
  );
}
