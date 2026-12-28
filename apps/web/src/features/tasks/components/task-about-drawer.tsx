import { ArrowLeft, History, Star, X } from 'lucide-react';
import { memo, useEffect, useMemo, useState } from 'react';
import type { FavoriteCard, TaskDetail, VaultItemType } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

import { BacklinksWindow } from '../../../shared/chat/backlinks-window.js';
import { ChatFavoritesWindowLazy } from '../../../shared/chat/chat-favorites-window-lazy.js';
import { useTaskConversation } from '../../../shared/chat/chat-queries.js';
import { ChatProfilePane } from '../../../shared/chat/chat-profile-pane.js';
import { ConversationMembersPanel } from '../../../shared/chat/conversation-members.js';
import { useJumpStore } from '../../../shared/chat/jump-store.js';
import {
  stageMessengerConversation,
  stageMessengerThread,
} from '../../../shared/chat/messenger-nav.js';
import { useConversationFavoritesCount } from '../../../shared/chat/vault-api.js';
import { VaultWindow } from '../../../shared/chat/vault-window.js';
import { openCardViaBridge } from '../../../shared/lib/card-bridge.js';
import { cardLink } from '../../../shared/lib/card-link.js';
import { formatDateTime } from '../../../shared/lib/format.js';
import { useTaskHistory } from '../api/task-history-query.js';
import { actionHistoryRows } from '../lib/task-history-rows.js';
import { taskAttachmentsToVault } from '../lib/task-vault-items.js';

function Section({
  icon: Icon,
  title,
  children,
}: {
  icon: typeof Star;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-lg border border-border p-3">
      <h4 className="flex items-center gap-2">
        <Icon className="size-3.5 text-muted-foreground" strokeWidth={1.75} />
        <NodeLabel label={title} />
      </h4>
      <div className="mt-2.5 flex flex-col gap-2">{children}</div>
    </section>
  );
}

/**
 * Выдвижная дополнительная панель «О задаче» — ВТАЛКИВАЮЩАЯ колонка справа
 * (не оверлей: чат и композер остаются доступны, вердикт владельца; плавный
 * пуш — transition-[width] на колонке-обёртке в task-card). Это ПАНЕЛЬ
 * БЕСЕДЫ задачи, как у групповых чатов мессенджера (вердикт владельца
 * 16.10, #252): профиль (аватар, «№ N · название», подпись с числом
 * участников, «Звук»/«Копировать ссылку»), строка «Участники» с видом
 * состава (тот же ConversationMembersPanel, состав ведёт задача — без
 * ручных команд), категории вложений с окном категории (VaultWindow), ниже —
 * история задачи. По умолчанию скрыта.
 */
export const TaskAboutDrawer = memo(function TaskAboutDrawer({
  task,
  open = true,
  onJumpToChat,
  onClose,
}: {
  task: TaskDetail;
  /** Видимость панели «О задаче» на десктопе (скрыта через `w-0` без размонтирования). */
  open?: boolean;
  /** Переключить карточку задачи на вкладку обсуждения при переходе из избранного. */
  onJumpToChat?: () => void;
  /** Нет на телефоне: «О задаче» там вкладка, а не выдвижная панель. */
  onClose?: () => void;
}) {
  // Вложения задачи = вложения её чата (#252): витрина беседы задачи,
  // строка беседы — тот же кэш by-task, что у обсуждения.
  const conversation = useTaskConversation(task.id).data;
  const conversationId = conversation?.id;
  const { extraCounts, extraItems } = useMemo(
    () => taskAttachmentsToVault(task.attachments),
    [task.attachments],
  );
  const [vaultType, setVaultType] = useState<VaultItemType | null>(null);
  const [favoritesOpen, setFavoritesOpen] = useState(false);
  const [backlinksOpen, setBacklinksOpen] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  const favoritesCount = useConversationFavoritesCount(conversationId, open);
  // Сбрасываем окно избранного при скрытии панели или смене задачи/беседы,
  // чтобы скрытое окно не съедало Escape и не оставалось поверх новой задачи (#1691).
  useEffect(() => {
    setFavoritesOpen(false);
  }, [open, conversationId, task.id]);

  function handleFavoriteJump(card: FavoriteCard) {
    useJumpStore.getState().request(card.conversationId, card.messageId, card.threadRootId);
    if (card.threadRootId || !onJumpToChat) {
      stageMessengerConversation(card.conversationId);
      stageMessengerThread(card.conversationId, card.threadRootId);
      openCardViaBridge({ kind: 'messenger', id: card.conversationId });
      return;
    }
    onJumpToChat();
  }
  const historyQuery = useTaskHistory(task.id);
  // Нажатия действий — строки журнала (#633, аудит Б3). Порядок серверный:
  // свежие первыми, курсор «Показать ещё» — старые.
  const actionRows = actionHistoryRows(
    (historyQuery.data?.pages ?? []).flatMap((page) => page.items),
  );
  const [favorite, setFavorite] = useState(false);

  return (
    // Геометрия панели беседы (вердикт владельца 15.09.2026; редизайн
    // 04.11.2026): панель — ПОЛНОВЫСОТНАЯ колонка-сиблинг, её шапка h-10
    // продолжает полосу вкладок правой зоны; верхняя строка (название слева,
    // избранное и крестик У КРАЯ справа) — на высоте полосы, border-b
    // продолжает линию; внутренних перегородок нет, единственная вертикаль —
    // структурная левая граница колонки.
    <aside
      className={cn(
        'relative flex h-full w-full flex-col bg-card',
        onClose && 'border-l border-border',
      )}
    >
      {/* На телефоне (`!onClose`) «О задаче» уже открыто как вкладка:
          показываем верхнюю полосу только при переходе внутрь «Участников». */}
      {onClose || membersOpen ? (
        <div
          className={cn(
            'flex shrink-0 items-center gap-2 border-b border-border px-3',
            onClose ? 'h-10' : 'h-11',
          )}
        >
          {membersOpen ? (
            <Button
              variant="ghost"
              size="icon"
              className="shrink-0 hover:bg-accent"
              onClick={() => setMembersOpen(false)}
              aria-label={ui.common.back}
              title={ui.common.back}
            >
              <ArrowLeft />
            </Button>
          ) : null}
          <NodeLabel label={membersOpen ? ui.chat.membersPanelTitle : ui.tasks.aboutTask} />
          {onClose ? (
            <div className="ml-auto flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => setFavorite((v) => !v)}
                aria-label={ui.tasks.favorite}
                className={cn(
                  'rounded-lg p-1.5 hover:bg-accent',
                  favorite ? 'text-warning' : 'text-muted-foreground',
                )}
              >
                <Star className={cn('size-4.5', favorite && 'fill-current')} />
              </button>
              <Button
                variant="ghost"
                size="icon"
                className="hover:bg-accent"
                onClick={onClose}
                aria-label={ui.common.close}
              >
                <X />
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
      {membersOpen && conversation ? (
        <ConversationMembersPanel conversation={conversation} onAddMembers={() => {}} />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
          {conversationId ? (
            // Профиль — по контенту: flex-1 панели беседы прижал бы историю к низу.
            <div className="shrink-0">
              <ChatProfilePane
                conversationId={conversationId}
                conversation={conversation}
                backlinkTarget={{ kind: 'task', id: task.id }}
                copyLinkOverride={cardLink({ kind: 'task', id: task.id })}
                extraVaultCounts={extraCounts}
                favoritesCount={favoritesCount}
                onOpenVaultType={setVaultType}
                onOpenFavorites={() => setFavoritesOpen(true)}
                onOpenBacklinks={() => setBacklinksOpen(true)}
                onOpenMembers={() => setMembersOpen(true)}
              />
            </div>
          ) : (
            <div className="shrink-0">
              <ChatProfilePane
                backlinkTarget={{ kind: 'task', id: task.id }}
                copyLinkOverride={cardLink({ kind: 'task', id: task.id })}
                extraVaultCounts={extraCounts}
                favoritesCount={favoritesCount}
                onOpenVaultType={setVaultType}
                onOpenFavorites={() => setFavoritesOpen(true)}
                onOpenBacklinks={() => setBacklinksOpen(true)}
              />
            </div>
          )}

          <Section icon={History} title={ui.tasks.history}>
            <span className="flex justify-between gap-2 text-sm">
              <span className="text-muted-foreground">{ui.tasks.created}</span>
              <span className="shrink-0 font-mono text-label-sm text-muted-foreground">
                {formatDateTime(task.createdAt)}
              </span>
            </span>
            <span className="flex justify-between gap-2 text-sm">
              <span className="text-muted-foreground">{ui.tasks.updated}</span>
              <span className="shrink-0 font-mono text-label-sm text-muted-foreground">
                {formatDateTime(task.updatedAt)}
              </span>
            </span>
            {/* Нажатия действий (#633, аудит Б3): строка журнала из event log,
                а не только блок в чате — видна и при выключенном чате, и
                участникам, когда нажимал администратор вне беседы. */}
            {actionRows.map((row) => (
              <div key={row.id} className="flex flex-col gap-0.5 border-t border-border/60 pt-2">
                <span className="flex items-baseline justify-between gap-2 text-sm">
                  <span className="min-w-0 text-muted-foreground">{row.text}</span>
                  <span className="shrink-0 font-mono text-label-sm text-muted-foreground">
                    {formatDateTime(row.at)}
                  </span>
                </span>
                <span className="text-xs text-muted-foreground">{row.actor}</span>
              </div>
            ))}
            {historyQuery.hasNextPage ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="self-start"
                disabled={historyQuery.isFetchingNextPage}
                onClick={() => void historyQuery.fetchNextPage()}
              >
                {ui.tasks.historyMore}
              </Button>
            ) : null}
          </Section>
        </div>
      )}
      {/* Окно категории витрины — поверх всей панели (скрыто при перекрытии поиском, чтобы не перехватывать Escape, #1964). */}
      {conversationId || extraItems.length > 0 ? (
        <VaultWindow
          conversationId={conversationId}
          extraItems={extraItems}
          type={open ? vaultType : null}
          onClose={() => setVaultType(null)}
        />
      ) : null}
      {conversationId ? (
        <ChatFavoritesWindowLazy
          conversationId={conversationId}
          open={open && favoritesOpen}
          onClose={() => setFavoritesOpen(false)}
          headerClass={onClose ? 'h-10' : 'h-11'}
          onJump={handleFavoriteJump}
        />
      ) : null}
      <BacklinksWindow
        target={{ kind: 'task', id: task.id }}
        open={open && backlinksOpen}
        onClose={() => setBacklinksOpen(false)}
        headerClass={onClose ? 'h-10' : 'h-11'}
      />
    </aside>
  );
});
