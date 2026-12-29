import { useEffect, useState, type ReactNode } from 'react';
import { ui, type ConversationListItem, type ProjectDetail } from '@nodus/contracts';

import { CardHeaderActionsPortal } from '../../../app/shell/card-header-actions.js';
import { ChatPanelToggle, ChatSidePanel } from '../../../shared/chat/chat-side-panel.js';
import { useChatPanelView } from '../../../shared/chat/chat-panel-toggle.js';
import {
  hasPendingProjectFolderFocus,
  subscribeProjectFolderActivation,
} from '../../../shared/lib/card-bridge.js';
import { cardLink } from '../../../shared/lib/card-link.js';
import type { CardTabDef } from '../../../shared/ui/entity-card/card-tab-strip.js';
import { MobileCardTabs } from '../../../shared/ui/entity-card/mobile-card-tabs.js';
import { ProjectHeaderActions } from './project-action-bar.js';

export interface MobileProjectCardProps {
  /** Открытый проект. */
  project: ProjectDetail;
  /** Список видимых вкладок карточки проекта. */
  tabDefs: readonly Pick<CardTabDef, 'id' | 'label' | 'badge'>[];
  /** Стартовая вкладка (как в десктопном состоянии области). */
  initialTab?: string;
  /** Канал проекта (если пользователь участник). */
  conversation?: ConversationListItem | null;
  /** Общий чат проекта (если пользователь участник). */
  chatConversation?: ConversationListItem | null;
  /** Рендер панели конкретной вкладки. */
  renderPanel: (tabId: string) => ReactNode;
}

/**
 * Мобильная карточка проекта (`< 768px`, #1283):
 * - единый бесшовный пейджер вкладок (`MobileCardTabs`) со свайпами;
 * - кнопка информации о беседе канала/чата (`ChatPanelToggle`) и панель `ChatSidePanel`;
 * - действия проекта (`ProjectHeaderActions`) в шапке слайдера.
 */
export function MobileProjectCard({
  project,
  tabDefs,
  initialTab,
  conversation,
  chatConversation,
  renderPanel,
}: MobileProjectCardProps) {
  const [mobileTab, setMobileTab] = useState<string>(() =>
    hasPendingProjectFolderFocus(project.id)
      ? 'structure'
      : (initialTab ?? tabDefs[0]?.id ?? 'structure'),
  );
  const [chatInfoOpen, setChatInfoOpen] = useState(false);
  const mobileTabs = tabDefs.map((t) => ({ id: t.id, label: t.label, badge: t.badge }));
  const conversationId = conversation?.id ?? null;
  const chatConversationId = chatConversation?.id ?? null;
  // Панель «О проекте»/поиск следуют за активной чат-вкладкой (#1846):
  // «Канал» и «Чат» — разные беседы, смена беседы сбрасывает поиск.
  const activeConversation =
    mobileTab === 'channel' && conversationId
      ? (conversation ?? null)
      : mobileTab === 'chat' && chatConversationId
        ? (chatConversation ?? null)
        : null;
  const panel = useChatPanelView({
    open: chatInfoOpen,
    onOpenChange: setChatInfoOpen,
    resetKey: `${project.id}:${activeConversation?.id ?? ''}`,
  });

  useEffect(
    () =>
      subscribeProjectFolderActivation(project.id, () => {
        setMobileTab('structure');
        setChatInfoOpen(false);
      }),
    [project.id],
  );

  function handleTabChange(next: string) {
    setMobileTab(next);
    if (next !== 'channel' && next !== 'chat') setChatInfoOpen(false);
  }

  return (
    <div className="relative flex h-full min-w-0 flex-col bg-card">
      <MobileCardTabs
        label={ui.projects.tabsLabel}
        tabs={mobileTabs}
        initial={initialTab}
        activeTab={mobileTab}
        onActiveChange={handleTabChange}
        trailing={
          activeConversation ? (
            <ChatPanelToggle open={chatInfoOpen} onToggle={panel.toggle} />
          ) : null
        }
        renderPanel={renderPanel}
      />
      {activeConversation ? (
        <ChatSidePanel
          conversationId={activeConversation.id}
          conversation={activeConversation}
          copyLinkOverride={cardLink({ kind: 'project', id: project.id })}
          open={chatInfoOpen}
          onClose={panel.close}
          title={ui.chat.aboutProject}
          headerClass="h-12"
          view={panel.view}
          onSearchBack={panel.backFromSearch}
          onOpenSearch={panel.openSearch}
        />
      ) : null}
      <CardHeaderActionsPortal>
        <ProjectHeaderActions project={project} />
      </CardHeaderActionsPortal>
    </div>
  );
}
