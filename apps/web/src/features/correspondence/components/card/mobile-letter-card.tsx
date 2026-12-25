import { useState } from 'react';
import { ArrowLeft, Waypoints } from 'lucide-react';
import { ui, type ConversationListItem, type LetterDetail } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import { ChatPanelToggle, ChatSidePanel } from '../../../../shared/chat/chat-side-panel.js';
import { useChatPanelView } from '../../../../shared/chat/chat-panel-toggle.js';
import { CardDataColumn } from '../../../../shared/ui/entity-card/card-data-column.js';
import {
  MobileTabPager,
  type MobileTabItem,
} from '../../../../shared/ui/entity-card/mobile-tab-pager.js';
import { LetterBodyView } from '../letter-body-view.js';
import { LetterActionBar } from './letter-action-bar.js';
import { LetterAttachedRefsBlock } from './letter-attached-refs.js';
import { LetterAttributes } from './letter-attributes.js';
import { LetterFieldsBoard } from './letter-fields-board.js';
import { LetterFilesBlock } from './letter-files-block.js';
import { LetterHistory } from './letter-history.js';
import { LetterRelationsDrawer } from './letter-relations-drawer.js';
import { LetterResolutionBlock } from './letter-resolution-block.js';
import { LetterChatTab } from './letter-side-tabs.js';

type MobileLetterTab = 'body' | 'details' | 'chat' | 'history';

export interface MobileLetterCardProps {
  /** Загруженные данные письма. */
  letter: LetterDetail;
  /** Беседа письма (если сотрудник — участник). */
  conversation?: ConversationListItem;
  /** Идёт ли присоединение к чату письма. */
  joining: boolean;
  /** Присоединиться / начать обсуждение. */
  onJoin: () => void;
  /** Открыть диалог приглашения участника. */
  onInvite: () => void;
  /** Открыть подтверждение удаления как спам. */
  onDeleteSpam: () => void;
  /** Состояние дерева связей письма. */
  branch: {
    open: boolean;
    rootId: string;
    canBack: boolean;
    toggle: () => void;
    back: () => void;
    navigate: (id: string) => void;
    close: () => void;
  };
}

/**
 * Одноколоночная мобильная карточка письма (`< 768px`, #1283):
 * единая полоса вкладок (`Письмо · Реквизиты · Чат · История`) на базе бесшовного
 * `MobileTabPager`, просмотр открытых вложений, полноэкранное дерево связей
 * и прилипший нижний `LetterActionBar`.
 */
export function MobileLetterCard({
  letter,
  conversation,
  joining,
  onJoin,
  onInvite,
  onDeleteSpam,
  branch,
}: MobileLetterCardProps) {
  const [tab, setTab] = useState<MobileLetterTab>('body');
  const [openedFileId, setOpenedFileId] = useState<string | null>(null);
  const [chatInfoOpen, setChatInfoOpen] = useState(false);
  const panel = useChatPanelView({
    open: chatInfoOpen,
    onOpenChange: setChatInfoOpen,
    resetKey: `${letter.id}:${conversation?.id ?? ''}`,
  });

  const openedFile = openedFileId
    ? (letter.attachments.find((item) => item.id === openedFileId) ?? null)
    : null;

  const tabs: MobileTabItem[] = [
    { id: 'body', label: ui.mobile.card.letterTabBody },
    { id: 'details', label: ui.mobile.card.letterTabDetails },
    { id: 'chat', label: ui.mobile.card.letterTabChat, badge: conversation?.unreadCount },
    { id: 'history', label: ui.mobile.card.letterTabHistory },
  ];

  /** Открытие вложения из блока файлов сразу переводит на вкладку «Письмо». */
  function openAttachment(fileId: string) {
    setOpenedFileId(fileId);
    setTab('body');
  }

  const trailing = (
    <>
      {tab === 'chat' && conversation ? (
        <ChatPanelToggle open={chatInfoOpen} onToggle={panel.toggle} />
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        onClick={branch.toggle}
        aria-expanded={branch.open}
        aria-label={ui.letters.relations.toggle}
        className={cn(
          'size-10 shrink-0',
          branch.open ? 'text-foreground' : 'text-muted-foreground',
        )}
      >
        <Waypoints className="size-4" strokeWidth={1.75} />
      </Button>
    </>
  );

  const renderPanel = (tabId: string) => {
    if (tabId === 'body') {
      return (
        <div className="flex min-h-0 flex-1 flex-col">
          {openedFile ? (
            <div className="flex shrink-0 items-center gap-2 border-b border-border bg-muted/40 px-3 py-1.5">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setOpenedFileId(null)}
                className="h-8 shrink-0 px-2"
              >
                <ArrowLeft className="size-4" />
                {ui.mobile.card.letterTabBody}
              </Button>
              <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                {openedFile.name}
              </span>
            </div>
          ) : null}
          <div className="min-h-0 flex-1">
            <LetterBodyView letter={letter} attachmentId={openedFile?.id} />
          </div>
        </div>
      );
    }
    if (tabId === 'details') {
      return (
        <CardDataColumn>
          <LetterResolutionBlock letter={letter} />
          <LetterFieldsBoard letter={letter} />
          <LetterAttributes letter={letter} />
          <LetterAttachedRefsBlock letter={letter} />
          <LetterFilesBlock letter={letter} activeId={openedFileId} onOpen={openAttachment} />
        </CardDataColumn>
      );
    }
    if (tabId === 'chat') {
      return (
        <LetterChatTab
          letter={letter}
          joining={joining}
          onJoin={() => {
            onJoin();
            setTab('chat');
          }}
        />
      );
    }
    return <LetterHistory letterId={letter.id} />;
  };

  return (
    <div className="relative flex h-full min-w-0 flex-col bg-card">
      <div className="min-h-0 flex-1 overflow-hidden">
        <MobileTabPager
          label={ui.letters.card.tabsLabel}
          tabs={tabs}
          activeId={tab}
          onTabChange={(next) => setTab(next as MobileLetterTab)}
          trailing={trailing}
          renderPanel={renderPanel}
        />
      </div>

      {/* Прилипший нижний бар маршрута и действий (скрыт во вкладке чата ради композера;
          safe-area уже вынесен под MobileBottomNav карточкой SliderPanel). */}
      {tab !== 'chat' ? (
        <div className="@container flex min-h-14 shrink-0 items-center border-t border-border bg-card px-3 py-2">
          <LetterActionBar letter={letter} onInvite={onInvite} onDeleteSpam={onDeleteSpam} />
        </div>
      ) : null}

      {/* Полноэкранный оверлей связей письма — блокирует свайпы вкладок под ним */}
      {branch.open ? (
        <div data-no-swipe="" className="absolute inset-0 z-30 flex flex-col bg-card">
          <LetterRelationsDrawer
            rootId={branch.rootId}
            currentId={letter.id}
            canManage={letter.canManageRelations}
            canBack={branch.canBack}
            onBack={branch.back}
            onNavigate={(id) => {
              branch.navigate(id);
              branch.close();
            }}
            onClose={branch.close}
          />
        </div>
      ) : null}

      {/* Полноэкранная панель «О беседе» при открытии из вкладки чата */}
      {conversation ? (
        <ChatSidePanel
          conversationId={conversation.id}
          conversation={conversation}
          open={chatInfoOpen}
          onClose={panel.close}
          title={ui.chat.aboutChat}
          headerClass="h-12"
          view={panel.view}
          onSearchBack={panel.backFromSearch}
          onOpenSearch={panel.openSearch}
        />
      ) : null}
    </div>
  );
}
