import { useState, type ReactNode } from 'react';
import { Mail, MessageSquare, Pencil, Phone } from 'lucide-react';
import {
  ui,
  type ConversationListItem,
  type PresenceStatus,
  type ProjectListItem,
  type TaskListItem,
  type UserCard,
  type UserListItem,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { ChatPanelToggle, ChatSidePanel } from '../../../shared/chat/chat-side-panel.js';
import { useChatPanelView } from '../../../shared/chat/chat-panel-toggle.js';
import type { EmployeeCardStartTab } from '../../../shared/chat/employee-card-nav.js';
import {
  MobileTabPager,
  type MobileTabItem,
} from '../../../shared/ui/entity-card/mobile-tab-pager.js';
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
  /** Беседа сотрудника (нужна `ChatSidePanel`, чтобы определить собственное «Избранное»). */
  directConversation?: ConversationListItem | null;
  /** Пристойка стартовой вкладки при переходе из мессенджера (#1618). */
  externalNav?: { tab: EmployeeCardStartTab; seq: number } | null;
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
 * верхняя полоса вкладок (`Профиль · Чат · Задачи · Проекты`) на базе бесшовного
 * `MobileTabPager`, быстрые кнопки связи без переполнения на 360px и полноэкранный чат.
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
  directConversation,
  externalNav = null,
  chat,
  onEnsureChatLoaded,
  onCreateTask,
  onCloseCard,
}: MobileEmployeeCardProps) {
  const [tab, setTab] = useState<MobileEmployeeTab>(() => externalNav?.tab ?? 'profile');
  const [editOpen, setEditOpen] = useState(false);
  const [chatInfoOpen, setChatInfoOpen] = useState(false);
  const [prevCardId, setPrevCardId] = useState(card.id);
  const [prevExternalSeq, setPrevExternalSeq] = useState(externalNav?.seq);
  const panel = useChatPanelView({
    open: chatInfoOpen,
    onOpenChange: setChatInfoOpen,
    resetKey: `${card.id}:${tab === 'chat' ? (directConversationId ?? '') : ''}`,
  });

  // Сброс активной вкладки и локальных окон при подмене сотрудника в той же карточке стека,
  // а также переключение при повторном внешнем переходе из мессенджера (#1618).
  if (prevCardId !== card.id) {
    setPrevCardId(card.id);
    setPrevExternalSeq(externalNav?.seq);
    setTab(externalNav?.tab ?? 'profile');
    setEditOpen(false);
    setChatInfoOpen(false);
  } else if (prevExternalSeq !== externalNav?.seq) {
    setPrevExternalSeq(externalNav?.seq);
    if (externalNav) {
      setTab(externalNav.tab);
      setChatInfoOpen(false);
    }
  }

  const isInvited = card.status === 'invited';

  const tabs: MobileTabItem[] = [
    { id: 'profile', label: ui.mobile.card.employeeTabProfile },
    ...(!isInvited
      ? [
          {
            id: 'chat',
            label: isOwnCard ? ui.chat.notes : ui.mobile.card.employeeTabChat,
          },
          {
            id: 'tasks',
            label: ui.mobile.card.employeeTabTasks,
            count: tasks.length || undefined,
          },
          {
            id: 'projects',
            label: ui.mobile.card.employeeTabProjects,
            count: projects.length || undefined,
          },
        ]
      : []),
  ];

  function selectTab(next: string) {
    const nextTab = next as MobileEmployeeTab;
    setTab(nextTab);
    if (nextTab === 'chat') onEnsureChatLoaded();
    else setChatInfoOpen(false);
  }

  const sanitizedPhone = card.mobilePhone ? card.mobilePhone.replace(/[^+\d]/g, '') : null;

  const renderPanel = (tabId: string) => {
    if (tabId === 'profile') {
      return (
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

          {/* Единая нижняя панель профиля (safe-area уже заложен под MobileBottomNav) */}
          {isOwnCard || (isInvited && canManage) ? (
            <div className="flex shrink-0 items-center gap-2 border-t border-border bg-card px-3 py-2.5">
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
              {canManage ? (
                <EmployeeActionsMenu key={card.id} card={card} onCloseCard={onCloseCard} />
              ) : null}
            </div>
          ) : !isInvited ? (
            <div className="flex shrink-0 items-center gap-2 border-t border-border bg-card px-3 py-2.5">
              <Button
                type="button"
                size="sm"
                variant="default"
                className="h-11 min-w-0 flex-1 gap-2"
                onClick={() => selectTab('chat')}
              >
                <MessageSquare className="size-4 shrink-0" strokeWidth={1.75} />
                <span className="truncate">{ui.mobile.card.writeMessage}</span>
              </Button>
              {sanitizedPhone ? (
                <Button
                  asChild
                  size={canManage && card.email ? 'icon' : 'sm'}
                  variant="outline"
                  className={
                    canManage && card.email ? 'size-11 shrink-0' : 'h-11 shrink-0 gap-2 px-3'
                  }
                >
                  <a href={`tel:${sanitizedPhone}`} aria-label={ui.mobile.card.call}>
                    <Phone className="size-4 shrink-0" strokeWidth={1.75} />
                    {!(canManage && card.email) ? <span>{ui.mobile.card.call}</span> : null}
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
                  key={card.id}
                  card={card}
                  onEdit={() => setEditOpen(true)}
                  onCloseCard={onCloseCard}
                />
              ) : null}
            </div>
          ) : null}
        </div>
      );
    }
    if (tabId === 'chat') return isInvited ? <InvitedCardPanel /> : chat;
    if (tabId === 'tasks') return <EmployeeTasksTab userId={card.id} onCreateTask={onCreateTask} />;
    return <EmployeeProjectsTab userId={card.id} />;
  };

  return (
    <div className="relative flex h-full min-w-0 flex-col bg-card">
      <MobileTabPager
        label={ui.employees.tabsLabel}
        tabs={tabs}
        activeId={tab}
        onTabChange={selectTab}
        trailing={
          tab === 'chat' && directConversationId ? (
            <ChatPanelToggle open={chatInfoOpen} onToggle={panel.toggle} />
          ) : null
        }
        renderPanel={renderPanel}
      />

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
          conversation={directConversation}
          open={chatInfoOpen && tab === 'chat'}
          onClose={panel.close}
          title={ui.chat.aboutChat}
          headerClass="h-12"
          view={tab === 'chat' ? panel.view : 'files'}
          onSearchBack={panel.backFromSearch}
          onOpenSearch={panel.openSearch}
        />
      ) : null}
    </div>
  );
}
