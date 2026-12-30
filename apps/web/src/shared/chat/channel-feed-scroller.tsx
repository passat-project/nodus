import type { ComponentProps, ReactNode, RefObject } from 'react';
import { ui, type ChatMessage, type ConversationListItem } from '@nodus/contracts';
import { Empty, EmptyTitle } from '@nodus/ui/components/empty';
import { MessageGroup } from '@nodus/ui/components/message';
import {
  MessageScroller,
  MessageScrollerContent,
  MessageScrollerViewport,
} from '@nodus/ui/components/message-scroller';
import { cn } from '@nodus/ui/lib/utils';

import { DayBubble } from './day-bubble.js';
import { FeedScrollerButton } from './feed-scroller-button.js';
import { FeedLoadingPlaceholder, FeedWindowBlocks } from './feed-window-blocks.js';
import { ChatGalleryScopeContext, type ChatGalleryScopeConfig } from './media-lightbox-store.js';
import type { FeedWindowApi } from './use-feed-window.js';
import { ConversationViewsLine } from './views-line.js';

/**
 * Скроллер ленты постов канала с якорением к низу и плавающей датой (#132, #175, #1134).
 */
export function ChannelFeedScroller({
  conversationId,
  conversation,
  viewportRef,
  isLoading,
  roots,
  selectionActive,
  boxActive,
  topSentinel,
  galleryScope,
  feedWindow,
  blocks,
  loadingOlder,
  hasMore,
  firstUnreadId,
  windowApi,
  unreadThreadNav,
  onOpenThread,
}: {
  conversationId: string;
  conversation: ConversationListItem | null;
  viewportRef: RefObject<HTMLDivElement | null>;
  isLoading: boolean;
  roots: ChatMessage[];
  selectionActive: boolean;
  boxActive: boolean;
  topSentinel: ReactNode;
  galleryScope: ChatGalleryScopeConfig;
  feedWindow: ComponentProps<typeof FeedWindowBlocks>['window'];
  blocks: ComponentProps<typeof FeedWindowBlocks>['blocks'];
  loadingOlder: boolean;
  hasMore: boolean;
  firstUnreadId: string | null;
  windowApi: FeedWindowApi;
  unreadThreadNav: ComponentProps<typeof FeedScrollerButton>['threadUnread'];
  onOpenThread?: (rootId: string) => void;
}) {
  return (
    <MessageScroller className="@container min-h-0 flex-1">
      <MessageScrollerViewport ref={viewportRef} className="[overflow-anchor:none]">
        <MessageScrollerContent
          className={cn(
            'feed-reveal pt-2 pr-4 pb-0 pl-4 @[480px]:pr-16',
            (selectionActive || boxActive) && 'select-none',
          )}
        >
          {isLoading ? (
            <FeedLoadingPlaceholder />
          ) : roots.length === 0 ? (
            <div className="flex h-full items-center justify-center">
              <Empty>
                <EmptyTitle>{ui.chat.feedEmpty}</EmptyTitle>
              </Empty>
            </div>
          ) : (
            <MessageGroup className="gap-0">
              {topSentinel}
              <ChatGalleryScopeContext.Provider value={galleryScope}>
                <FeedWindowBlocks window={feedWindow} blocks={blocks} />
              </ChatGalleryScopeContext.Provider>
              <ConversationViewsLine
                conversationId={conversationId}
                conversation={conversation}
                messages={roots}
                className="mt-1"
              />
            </MessageGroup>
          )}
        </MessageScrollerContent>
      </MessageScrollerViewport>
      <DayBubble viewportRef={viewportRef} loading={loadingOlder} hasMore={hasMore} />
      <FeedScrollerButton
        conversationId={conversationId}
        firstUnreadId={firstUnreadId}
        viewportRef={viewportRef}
        unreadCount={conversation?.unreadCount ?? 0}
        unread={conversation?.unread ?? null}
        unreadReactionsCount={conversation?.unreadReactionsCount ?? 0}
        unreadMentionsCount={conversation?.unreadMentionsCount ?? 0}
        readOnly={Boolean(conversation?.readOnly)}
        onOpenThread={onOpenThread}
        feedWindow={windowApi}
        threadUnread={unreadThreadNav}
      />
    </MessageScroller>
  );
}
