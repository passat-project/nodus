import { useState, type ReactNode } from 'react';
import { Mail, MessageSquare, Pencil, Phone } from 'lucide-react';
import {
  ui,
  type PresenceStatus,
  type ProjectListItem,
  type TaskListItem,
  type UserCard,
  type UserListItem,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import { ChatPanelToggle, ChatSidePanel } from '../../../shared/chat/chat-side-panel.js';
import { EmployeeActionsMenu } from './employee-actions-menu.js';
import { EmployeeProjectsTab, EmployeeTasksTab } from './employee-journal-tabs.js';
import { EmployeeProfileDialog } from './employee-profile-dialog.js';
import { EmployeeProfileTab } from './employee-profile-tab.js';
import { InvitedCardPanel } from './invited-card-panel.js';

type MobileEmployeeTab = 'profile' | 'chat' | 'tasks' | 'projects';

export interface MobileEmployeeCardProps {
  /** Полные данные карточки сотрудника. */
  card: UserCard;
  /** Строка справочника для структурных полей. */
  listItem: UserListItem;
  /** Полный список пользователей (для редактирования профиля). */
  users: readonly UserListItem[];
  /** Руководитель сотрудника. */
  manager: UserListItem | undefined;
  /** Подчинённые сотрудника. */
  subordinates: UserListItem[];
  /** Идентификаторы заместителей. */
  deputyIds: ReadonlySet<string>;
  /** Статус присутствия. */
  presenceStatus: PresenceStatus;
  /** Это карточка текущего пользователя. */
  isOwnCard: boolean;
  /** Права администратора справочника. */
  canManage: boolean;
  /** Задачи сотрудника. */
  tasks: TaskListItem[];
  /** Проекты сотрудника. */
  projects: ProjectListItem[];
  /** ID личного диалога (если загружен). */
  directConversationId?: string;
  /** Рендер ленты личного диалога. */
  chat: ReactNode;
  /** Уведомить хост об открытии вкладки «Чат» для ленивой загрузки диалога. */
  onEnsureChatLoaded: () => void;
  /** Создать задачу на сотрудника. */
  onCreateTask: () => void;
  /** Закрыть карточку сотрудника. */
  onCloseCard: () => void;
}

/**
 * Одноколоночная мобильная карточка сотрудника (`< 768px`, #1283):
 * верхняя полоса вкладок (`Профиль · Чат · Задачи · Проекты`), быстрые
 * кнопки связи (`Позвонить`, `Написать`, `Почта`) в профиле и полноэкранный
 * чат с панелью «О беседе».
 */
export function MobileEmployeeCard({
  card,
  listItem,
  users,
  manager,
  subordinates,
  deputyIds,
  presenceStatus,
  isOwnCard,
  canManage,
  tasks,
  projects,
  directConversationId,
  chat,
  onEnsureChatLoaded,
  onCreateTask,
  onCloseCard,
}: MobileEmployeeCardProps) {
  const [tab, setTab] = useState<MobileEmployeeTab>('profile');
  const [editOpen, setEditOpen] = useState(false);
  const [chatInfoOpen, setChatInfoOpen] = useState(false);

  const isInvited = card.status === 'invited';

  const tabs: { id: MobileEmployeeTab; label: string; count?: number }[] = [
    { id: 'profile', label: ui.mobile.card.employeeTabProfile },
    ...(!isInvited
      ? [
          {
            id: 'chat' as const,
            label: isOwnCard ? ui.chat.notes : ui.mobile.card.employeeTabChat,
          },
          {
            id: 'tasks' as const,
            label: ui.mobile.card.employeeTabTasks,
            count: tasks.length || undefined,
          },
          {
            id: 'projects' as const,
            label: ui.mobile.card.employeeTabProjects,
            count: projects.length || undefined,
          },
        ]
      : []),
  ];

  function selectTab(next: MobileEmployeeTab) {
    setTab(next);
    if (next === 'chat') onEnsureChatLoaded();
  }

  const sanitizedPhone = card.mobilePhone ? card.mobilePhone.replace(/[^+\d]/g, '') : null;

  return (
    <div className="relative flex h-full min-w-0 flex-col bg-card">
      {/* Полоса вкладок с неизменным font-weight (Δx = 0px, Δh = 0px) */}
      <div className="flex shrink-0 items-center border-b border-border bg-card px-2">
        <div
          role="tablist"
          aria-label={ui.employees.tabsLabel}
          data-no-scrollbar
          className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
        >
          {tabs.map((item) => {
            const selected = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => selectTab(item.id)}
                className={cn(
                  'flex h-10 shrink-0 items-center gap-1 border-b-2 px-2 text-sm font-medium whitespace-nowrap transition-colors',
                  selected
                    ? 'border-primary text-foreground'
                    : 'border-transparent text-muted-foreground hover:text-foreground',
                )}
              >
                <span>{item.label}</span>
                {item.count ? (
                  <span className="font-mono text-xs text-muted-foreground tabular-nums">
                    {item.count}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>

        {tab === 'chat' && directConversationId ? (
          <ChatPanelToggle open={chatInfoOpen} onToggle={() => setChatInfoOpen((prev) => !prev)} />
        ) : null}
      </div>

      {/* Тело выбранной вкладки */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {tab === 'profile' ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 overflow-hidden">
              <EmployeeProfileTab
                card={card}
                listItem={listItem}
                manager={manager}
                subordinates={subordinates}
                deputyIds={deputyIds}
                presenceStatus={presenceStatus}
                canEditAvatar={isOwnCard}
              />
            </div>

            {/* Единая нижняя панель профиля в зоне большого пальца (#1283):
                - свой профиль: кнопка «Редактировать профиль» + шторка действий (если админ);
                - чужой активный профиль: «Написать» / «Позвонить» / «Почта» + «⋯» (с правкой для админа);
                - приглашённый: правка и управление приглашением для админа. */}
            {isOwnCard || (isInvited && canManage) ? (
              <div className="flex shrink-0 items-center gap-2 border-t border-border bg-card px-4 py-2.5 pb-[max(env(safe-area-inset-bottom,0px),10px)]">
                <Button
                  type="button"
                  size="sm"
                  variant="default"
                  className="h-11 flex-1 gap-2"
                  onClick={() => setEditOpen(true)}
                >
                  <Pencil className="size-4" strokeWidth={1.75} />
                  {ui.employees.editProfile}
                </Button>
                {canManage ? <EmployeeActionsMenu card={card} onCloseCard={onCloseCard} /> : null}
              </div>
            ) : !isInvited ? (
              <div className="flex shrink-0 items-center gap-2 border-t border-border bg-card px-4 py-2.5 pb-[max(env(safe-area-inset-bottom,0px),10px)]">
                <Button
                  type="button"
                  size="sm"
                  variant="default"
                  className="h-11 flex-1 gap-2"
                  onClick={() => selectTab('chat')}
                >
                  <MessageSquare className="size-4" strokeWidth={1.75} />
                  {ui.mobile.card.writeMessage}
                </Button>
                {sanitizedPhone ? (
                  <Button asChild size="sm" variant="outline" className="h-11 flex-1 gap-2">
                    <a href={`tel:${sanitizedPhone}`}>
                      <Phone className="size-4" strokeWidth={1.75} />
                      {ui.mobile.card.call}
                    </a>
                  </Button>
                ) : null}
                {card.email ? (
                  <Button asChild size="icon" variant="outline" className="size-11 shrink-0">
                    <a href={`mailto:${card.email}`} aria-label={ui.mobile.card.writeEmail}>
                      <Mail className="size-4" strokeWidth={1.75} />
                    </a>
                  </Button>
                ) : null}
                {canManage ? (
                  <EmployeeActionsMenu
                    card={card}
                    onEdit={() => setEditOpen(true)}
                    onCloseCard={onCloseCard}
                  />
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        {tab === 'chat' ? isInvited ? <InvitedCardPanel /> : chat : null}
        {tab === 'tasks' ? <EmployeeTasksTab userId={card.id} onCreateTask={onCreateTask} /> : null}
        {tab === 'projects' ? <EmployeeProjectsTab userId={card.id} /> : null}
      </div>

      {editOpen ? (
        <EmployeeProfileDialog
          open={editOpen}
          onOpenChange={setEditOpen}
          card={card}
          users={[...users]}
          canManage={canManage}
        />
      ) : null}

      {directConversationId ? (
        <ChatSidePanel
          conversationId={directConversationId}
          open={chatInfoOpen}
          onClose={() => setChatInfoOpen(false)}
          title={ui.chat.aboutChat}
          headerClass="h-10"
        />
      ) : null}
    </div>
  );
}
