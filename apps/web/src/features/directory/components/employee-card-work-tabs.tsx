import { FolderKanban, ListTodo, MessageSquare } from 'lucide-react';
import { useId, type KeyboardEvent, type ReactNode } from 'react';
import type { ProjectListItem, TaskListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';
import { SurfaceVisibilityProvider } from '../../../shared/lib/surface-visibility.js';

import { ChatPanelToggle } from '../../../shared/chat/chat-side-panel.js';
import { ChatSearchToggle } from '../../../shared/chat/chat-panel-toggle.js';
import { CardTabStrip, type CardTabDef } from '../../../shared/ui/entity-card/card-tab-strip.js';
import { EmployeeProjectsTab, EmployeeTasksTab } from './employee-journal-tabs.js';

/** Раздел ПРАВОЙ зоны карточки сотрудника: профиль — не вкладка, он всегда
 *  слева (вердикт владельца 11.11.2026). */
export type EmployeeWorkTab = 'chat' | 'tasks' | 'projects';

const TAB_IDS: readonly EmployeeWorkTab[] = ['chat', 'tasks', 'projects'];

/**
 * Правая рабочая зона карточки сотрудника (#750, вердикт 11.11.2026): общая
 * полоса вкладок карточек (`CardTabStrip`) — «Чат» (своя карточка —
 * «Избранное»), «Задачи», «Проекты»; меню/тоггл панели беседы — в правом
 * слоте. Содержимое вкладки монтируется при ПЕРВОМ показе и живёт скрытым
 * (`pointer-events-none invisible opacity-0` + `inert`), как общий слой
 * панелей вкладок карточек (#959): `opacity` — композиторное свойство, гасит
 * панель в кадре переключения (иначе `visibility` с `transition-all` кнопок
 * догоняло её на ~150 мс, #1037), `visibility` оставлен — он не отменяет
 * IntersectionObserver (#770). Скролл, фильтры журналов и
 * черновик чата не сбрасываются. Тоггл панели — только у чата, ушедшая
 * панель не сбрасывает своё состояние (решает хост).
 */
export function EmployeeCardWorkTabs({
  active,
  visited,
  onActivate,
  isOwnCard,
  userId,
  chat,
  tasks,
  onCreateTask,
  projects,
  panelOpen,
  onPanelToggle,
  searchOpen,
  onSearchOpen,
  hasConversation = true,
}: {
  active: EmployeeWorkTab;
  /** Вкладки, которые уже показывались: после первого показа не размонтируются. */
  visited: readonly EmployeeWorkTab[];
  onActivate: (tab: EmployeeWorkTab) => void;
  /** Своя карточка: личный диалог с собой — «Избранное», не «Чат». */
  isOwnCard: boolean;
  /** Сотрудник карточки: вкладки грузят свои журналы сами (поиск — серверный). */
  userId: string;
  /** Лента личного диалога (данные/ошибки грузит карточка). */
  chat: ReactNode;
  tasks: TaskListItem[];
  onCreateTask: () => void;
  projects: ProjectListItem[];
  /** Панель беседы открыта (её видимость решает хост по активной вкладке). */
  panelOpen: boolean;
  onPanelToggle: () => void;
  /** Панель беседы в виде поиска (#1846). */
  searchOpen: boolean;
  onSearchOpen: () => void;
  /** Диалог загружен и доступен — иначе лупа и тоггл панели скрыты. */
  hasConversation?: boolean;
}) {
  const baseId = useId();
  const domId = (tab: EmployeeWorkTab) => `${baseId}-${tab}`;

  const strip: CardTabDef[] = [
    {
      id: 'chat',
      label: isOwnCard ? ui.chat.notes : ui.employees.tabChat,
      icon: <MessageSquare className="size-3.5 shrink-0" />,
    },
    {
      id: 'tasks',
      label: ui.employees.tabTasks,
      icon: <ListTodo className="size-3.5 shrink-0" />,
      badge: tasks.length || undefined,
    },
    {
      id: 'projects',
      label: ui.employees.tabProjects,
      icon: <FolderKanban className="size-3.5 shrink-0" />,
      badge: projects.length || undefined,
    },
  ];

  function onStripKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    const index = TAB_IDS.indexOf(active);
    const next =
      TAB_IDS[(index + (event.key === 'ArrowRight' ? 1 : -1) + TAB_IDS.length) % TAB_IDS.length];
    if (!next) return;
    event.preventDefault();
    onActivate(next);
    document.getElementById(`${domId(next)}-tab`)?.focus();
  }

  function panel(tab: EmployeeWorkTab) {
    if (tab === 'chat') return chat;
    if (tab === 'tasks') {
      return <EmployeeTasksTab userId={userId} onCreateTask={onCreateTask} />;
    }
    return <EmployeeProjectsTab userId={userId} />;
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {/* Ряд полосы — как `CardTabStripRow` движка областей (#746): фон
          карточки и нижняя граница живут на ряду, а не на полосе. Полоса
          растянута на всю ширину, чтобы слот действий (тоггл панели беседы)
          стоял в ПРАВОМ УГЛУ, как в мессенджере, а не сразу за вкладками. */}
      <div className="flex h-10 shrink-0 border-b border-border bg-card">
        <div className="min-w-0 flex-1">
          <CardTabStrip
            label={ui.employees.tabsLabel}
            tabs={strip}
            active={active}
            onActivate={(id) => onActivate(id as EmployeeWorkTab)}
            idPrefix={baseId}
            onKeyDown={onStripKeyDown}
            actions={
              active === 'chat' && hasConversation ? (
                <>
                  <ChatSearchToggle active={searchOpen} onOpen={onSearchOpen} />
                  <ChatPanelToggle open={panelOpen} onToggle={onPanelToggle} />
                </>
              ) : null
            }
          />
        </div>
      </div>
      <div className="relative min-h-0 flex-1">
        {TAB_IDS.filter((tab) => visited.includes(tab)).map((tab) => {
          const isActive = tab === active;
          return (
            <div
              key={tab}
              role="tabpanel"
              id={`${domId(tab)}-panel`}
              aria-labelledby={`${domId(tab)}-tab`}
              inert={!isActive}
              className={cn(
                'absolute inset-0',
                !isActive && 'pointer-events-none invisible opacity-0',
              )}
            >
              {/* Неактивная смонтированная вкладка «Чат» не должна читать входящие (#1516). */}
              <SurfaceVisibilityProvider visible={isActive}>{panel(tab)}</SurfaceVisibilityProvider>
            </div>
          );
        })}
      </div>
    </div>
  );
}
