import { MessageSquare } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  stripMentionTokens,
  stripRichTextToPlain,
  ui,
  type ChannelThreadAttachmentKind,
  type ChannelThreadItem,
  type ChannelThreadsScope,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { CountBadge } from '@nodus/ui/components/count-badge';
import { Empty, EmptyContent, EmptyTitle } from '@nodus/ui/components/empty';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { cn } from '@nodus/ui/lib/utils';

import { useAuthStore } from '../auth-store.js';
import { formatListTimestamp, withoutPatronymic } from '../lib/format.js';
import { useChannelThreads } from './channel-threads-api.js';

/** Подписи превью вложений, если у поста или ответа нет текста. */
const THREAD_ATTACH_LABEL: Record<ChannelThreadAttachmentKind, string> = {
  image: ui.chat.quotePhoto,
  video: ui.chat.quoteVideo,
  voice: ui.chat.voice,
  file: ui.chat.quoteFile,
  sticker: ui.chat.stickerPreview,
};

/** Извлекает читаемую однострочную сводку текста сообщения или его вложения. */
function formatThreadSnippet(
  text: string,
  textFormat: 'plain' | 'markdown' | undefined,
  attachmentKind: ChannelThreadAttachmentKind | null,
  deleted = false,
): string {
  if (deleted) return ui.chat.deletedPlaceholder;
  const plain = (textFormat === 'markdown' ? stripRichTextToPlain(text) : stripMentionTokens(text))
    .replace(/\s+/g, ' ')
    .trim();
  if (plain) return plain;
  return attachmentKind ? THREAD_ATTACH_LABEL[attachmentKind] : ui.chat.discussion;
}

/**
 * Правая панель «Обсуждения» канала (#1955): список тредов канала, отсортированный
 * по последнему ответу сверху, с переключателем `Отслеживаю` (наблюдаемые треды) / `Все`.
 * Клик по строке открывает тред и подматывает ленту канала к его корневому посту.
 */
export function ChannelThreadsPanel({
  conversationId,
  active,
  onSelectThread,
}: {
  conversationId: string;
  /** Панель видима (выключает сетевой запрос, пока вид скрыт). */
  active: boolean;
  /** Открыть выбранное обсуждение по `threadRootId`. */
  onSelectThread: (threadRootId: string) => void;
}) {
  const meId = useAuthStore((s) => s.user?.id ?? null);
  const [scope, setScope] = useState<ChannelThreadsScope>('mine');
  const query = useChannelThreads(conversationId, scope, active);

  const items = useMemo<ChannelThreadItem[]>(
    () => (query.data?.pages ?? []).flatMap((page) => page.items),
    [query.data],
  );

  const tabs: readonly { id: ChannelThreadsScope; label: string; hint: string }[] = [
    { id: 'mine', label: ui.chat.threadsTabMine, hint: ui.chat.threadsTabMineHint },
    { id: 'all', label: ui.chat.threadsTabAll, hint: ui.chat.threadsTabAllHint },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="shrink-0 px-3 pt-2.5 pb-2">
        <div
          role="tablist"
          aria-label={ui.chat.threadsPanelTitle}
          className="grid grid-cols-2 gap-1"
        >
          {tabs.map((tab) => {
            const selected = scope === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                title={tab.hint}
                onClick={() => setScope(tab.id)}
                className={cn(
                  'flex h-8 cursor-pointer items-center justify-center rounded-lg px-2 text-xs whitespace-nowrap transition-colors',
                  selected
                    ? 'bg-accent font-medium text-accent-foreground'
                    : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
                )}
              >
                <span className="optical-center">{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2 pb-4" data-no-scrollbar>
        {query.isLoading && items.length === 0 ? (
          <div className="flex flex-col gap-2 px-1 pt-1">
            {[0, 1, 2, 3].map((idx) => (
              <Skeleton key={idx} className="h-16 w-full rounded-lg" />
            ))}
          </div>
        ) : query.isError && items.length === 0 ? (
          <div className="flex h-full min-h-40 items-center justify-center px-3 py-8">
            <Empty>
              <EmptyTitle>{ui.common.loadError}</EmptyTitle>
              <EmptyContent>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void query.refetch()}
                >
                  {ui.common.retry}
                </Button>
              </EmptyContent>
            </Empty>
          </div>
        ) : items.length === 0 ? (
          <div className="flex h-full min-h-40 items-center justify-center px-3 py-8">
            <Empty>
              <EmptyTitle>
                {scope === 'mine' ? ui.chat.threadsEmptyMine : ui.chat.threadsEmptyAll}
              </EmptyTitle>
            </Empty>
          </div>
        ) : (
          <div className="flex flex-col gap-0.5">
            {items.map((item) => {
              const rootTitle = formatThreadSnippet(
                item.rootText,
                item.rootTextFormat,
                item.rootAttachmentKind,
                item.rootDeleted,
              );
              const replyAuthor =
                item.lastReply.author.id === meId
                  ? ui.chat.readByYou
                  : withoutPatronymic(item.lastReply.author.displayName);
              const replySnippet = formatThreadSnippet(
                item.lastReply.text,
                item.lastReply.textFormat,
                item.lastReply.attachmentKind,
              );
              return (
                <button
                  key={item.threadRootId}
                  type="button"
                  data-thread-row={item.threadRootId}
                  onClick={() => onSelectThread(item.threadRootId)}
                  className="flex w-full flex-col gap-1 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-accent/50 focus-visible:bg-accent/60 focus-visible:outline-none"
                >
                  <div className="flex min-w-0 items-baseline justify-between gap-2">
                    <span className="min-w-0 truncate text-sm font-medium text-foreground">
                      {rootTitle}
                    </span>
                    <span className="shrink-0 whitespace-nowrap font-mono text-label-sm text-muted-foreground tabular-nums">
                      {formatListTimestamp(item.lastActivityAt)}
                    </span>
                  </div>
                  <div className="flex min-w-0 items-end justify-between gap-2">
                    <span className="line-clamp-2 min-w-0 flex-1 break-words text-xs leading-[1.4] text-muted-foreground">
                      <span className="text-foreground/75">{replyAuthor}:</span> {replySnippet}
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5 pb-0.5">
                      <span className="inline-flex items-center gap-0.5 font-mono text-label-sm text-muted-foreground tabular-nums">
                        <MessageSquare className="size-3 shrink-0" strokeWidth={1.75} aria-hidden />
                        {item.repliesCount}
                      </span>
                      {item.unreadCount > 0 ? (
                        <CountBadge count={item.unreadCount} tone="muted" size="sm" />
                      ) : null}
                    </span>
                  </div>
                </button>
              );
            })}
            {query.hasNextPage ? (
              <div className="pt-2">
                <Button
                  type="button"
                  variant="ghost"
                  className="w-full text-muted-foreground"
                  disabled={query.isFetchingNextPage}
                  onClick={() => void query.fetchNextPage()}
                >
                  {ui.chat.threadsLoadMore}
                </Button>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
