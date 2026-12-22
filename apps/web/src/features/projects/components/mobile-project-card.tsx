import { useEffect, useState, type ReactNode } from 'react';
import { ui, type ConversationListItem, type ProjectDetail } from '@nodus/contracts';

import { CardHeaderActionsPortal } from '../../../app/shell/card-header-actions.js';
import { ChatPanelToggle, ChatSidePanel } from '../../../shared/chat/chat-side-panel.js';
import {
  hasPendingProjectFolderFocus,
  subscribeProjectFolderActivation,
} from '../../../shared/lib/card-bridge.js';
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
  /** Рендер панели конкретной вкладки. */
  renderPanel: (tabId: string) => ReactNode;
}

/**
 * Мобильная карточка проекта (`< 768px`, #1283):
 * - единый бесшовный пейджер вкладок (`MobileCardTabs`) со свайпами;
 * - кнопка информации о канале (`ChatPanelToggle`) и панель `ChatSidePanel`;
 * - действия проекта (`ProjectHeaderActions`) в шапке слайдера.
 */
export function MobileProjectCard({
  project,
  tabDefs,
  initialTab,
  conversation,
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

  useEffect(
    () => subscribeProjectFolderActivation(project.id, () => setMobileTab('structure')),
    [project.id],
  );

  return (
    <div className="relative flex h-full min-w-0 flex-col bg-card">
      <MobileCardTabs
        label={ui.projects.tabsLabel}
        tabs={mobileTabs}
        initial={initialTab}
        activeTab={mobileTab}
        onActiveChange={setMobileTab}
        trailing={
          mobileTab === 'channel' && conversationId ? (
            <ChatPanelToggle open={chatInfoOpen} onToggle={() => setChatInfoOpen((v) => !v)} />
          ) : null
        }
        renderPanel={renderPanel}
      />
      {conversation ? (
        <ChatSidePanel
          conversationId={conversation.id}
          conversation={conversation}
          open={chatInfoOpen}
          onClose={() => setChatInfoOpen(false)}
          title={ui.chat.aboutProject}
          headerClass="h-12"
        />
      ) : null}
      <CardHeaderActionsPortal>
        <ProjectHeaderActions project={project} />
      </CardHeaderActionsPortal>
    </div>
  );
}
