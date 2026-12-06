import { useState } from 'react';
import { ArrowLeft, Waypoints } from 'lucide-react';
import { ui, type ConversationListItem, type LetterDetail } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import { ChatPanelToggle, ChatSidePanel } from '../../../../shared/chat/chat-side-panel.js';
import { TabUnreadBadge } from '../../../../shared/chat/tab-unread-badge.js';
import { CardDataColumn } from '../../../../shared/ui/entity-card/card-data-column.js';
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
 * единая верхняя полоса вкладок (`Письмо · Реквизиты · Чат · История`),
 * просмотр открытых вложений, полноэкранное дерево связей и прилипший
 * нижний `LetterActionBar` с кнопками маршрута и резолюции.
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

  const openedFile = openedFileId
    ? (letter.attachments.find((item) => item.id === openedFileId) ?? null)
    : null;

  const tabs: { id: MobileLetterTab; label: string; badge?: number }[] = [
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

  return (
    <div className="relative flex h-full min-w-0 flex-col bg-card">
      {/* Единая мобильная полоса вкладок без смены font-weight (Δx = 0px, Δh = 0px) */}
      <div className="flex shrink-0 items-center border-b border-border bg-card px-2">
        <div
          role="tablist"
          aria-label={ui.letters.card.tabsLabel}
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
                onClick={() => setTab(item.id)}
                className={cn(
                  'flex h-10 shrink-0 items-center gap-1.5 border-b-2 px-2.5 text-sm font-medium whitespace-nowrap transition-colors',
                  selected
                    ? 'border-primary text-foreground'
                    : 'border-transparent text-muted-foreground hover:text-foreground',
                )}
              >
                <span>{item.label}</span>
                {item.badge ? <TabUnreadBadge count={item.badge} /> : null}
              </button>
            );
          })}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {tab === 'chat' && conversation ? (
            <ChatPanelToggle
              open={chatInfoOpen}
              onToggle={() => setChatInfoOpen((prev) => !prev)}
            />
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
        </div>
      </div>

      {/* Тело активной вкладки */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {tab === 'body' ? (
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
        ) : null}

        {tab === 'details' ? (
          <CardDataColumn>
            <LetterResolutionBlock letter={letter} />
            <LetterFieldsBoard letter={letter} />
            <LetterAttributes letter={letter} />
            <LetterAttachedRefsBlock letter={letter} />
            <LetterFilesBlock letter={letter} activeId={openedFileId} onOpen={openAttachment} />
          </CardDataColumn>
        ) : null}

        {tab === 'chat' ? (
          <LetterChatTab
            letter={letter}
            joining={joining}
            onJoin={() => {
              onJoin();
              setTab('chat');
            }}
          />
        ) : null}

        {tab === 'history' ? <LetterHistory letterId={letter.id} /> : null}
      </div>

      {/* Прилипший нижний бар маршрута и действий (скрыт во вкладке чата ради композера) */}
      {tab !== 'chat' ? (
        <div className="@container flex min-h-14 shrink-0 items-center border-t border-border bg-card px-3 py-2 pb-[max(env(safe-area-inset-bottom,0px),0.5rem)]">
          <LetterActionBar letter={letter} onInvite={onInvite} onDeleteSpam={onDeleteSpam} />
        </div>
      ) : null}

      {/* Полноэкранный оверлей связей письма */}
      {branch.open ? (
        <div className="absolute inset-0 z-30 flex flex-col bg-card">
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
          onClose={() => setChatInfoOpen(false)}
          title={ui.chat.aboutChat}
          headerClass="h-10"
        />
      ) : null}
    </div>
  );
}
