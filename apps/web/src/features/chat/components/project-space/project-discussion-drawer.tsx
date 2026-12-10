import { ArrowLeft, Eye, EyeOff, SquareArrowOutUpRight, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ui, type ProjectFeedCard } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';
import { toast } from 'sonner';

import { useOpenCard } from '../../../../app/shell/use-card-stack.js';
import {
  isSideBySide,
  MIN_THREAD_W,
  THREAD_DEFAULT_W,
  THREAD_MAX_W,
  threadMaxW,
  threadWidth,
} from '../../../../shared/chat/channel-layout.js';
import { ConversationPane } from '../../../../shared/chat/conversation-pane.js';
import {
  useConversationById,
  useFollowConversation,
  useJoinConversation,
} from '../../../../shared/chat/project-space-queries.js';
import { ThreadPane } from '../../../../shared/chat/thread-pane.js';
import { hasOpenPopperLayer } from '../../../../shared/lib/overlay-layers.js';
import {
  DRAWER_WIDTH_TRANSITION,
  usePresenceValue,
} from '../../../../shared/ui/panel/drawer-motion.js';
import { usePaneWidth } from '../../../../shared/ui/use-pane-width.js';

/** Тело открытой панели `ОБСУЖДЕНИЕ`: `ThreadPane` для поста Канала или `ConversationPane` для остальных веток. */
function DiscussionBody({
  projectId,
  card,
  drill,
  onClose,
}: {
  projectId: string;
  card: ProjectFeedCard;
  drill: boolean;
  onClose: () => void;
}) {
  const openCard = useOpenCard();
  const followMutation = useFollowConversation(projectId);
  const joinMutation = useJoinConversation(projectId);
  const convQuery = useConversationById(
    card.conversationId,
    (card.kind === 'task' || card.kind === 'letter') && !card.isMember,
  );
  const canQuietWatch = Boolean(
    (card.kind === 'task' || card.kind === 'letter') &&
    !card.isMember &&
    convQuery.data?.readOnly &&
    convQuery.data.canJoin,
  );
  const [following, setFollowing] = useState(card.following);

  useEffect(() => {
    setFollowing(card.following);
  }, [card.id, card.following]);

  if (card.kind === 'channel_post' && card.rootMessageId) {
    return (
      <ThreadPane
        conversationId={card.conversationId}
        threadRootId={card.rootMessageId}
        onClose={onClose}
        barClass="h-10"
        variant={drill ? 'drill' : 'side'}
      />
    );
  }

  const linkedCard =
    card.kind === 'task' && card.entityId
      ? { label: ui.chat.openTask, ref: { kind: 'task' as const, id: card.entityId } }
      : card.kind === 'letter' && card.entityId
        ? { label: ui.chat.openLetter, ref: { kind: 'letter' as const, id: card.entityId } }
        : null;

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-card">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3">
        {drill ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onClose}
            aria-label={ui.common.back}
            className="shrink-0"
          >
            <ArrowLeft className="size-4" strokeWidth={1.75} />
          </Button>
        ) : null}
        <span
          className="min-w-0 flex-1 truncate text-sm font-medium text-foreground"
          title={card.title}
        >
          {card.entityNumber ? `${card.entityNumber} · ` : ''}
          {card.title}
        </span>
        {linkedCard ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={() => openCard(linkedCard.ref)}
            aria-label={linkedCard.label}
            title={linkedCard.label}
            className="shrink-0 text-muted-foreground"
          >
            <SquareArrowOutUpRight className="size-4" strokeWidth={1.75} />
          </Button>
        ) : null}
        {card.kind === 'project_node' ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={followMutation.isPending}
            aria-label={following ? ui.chat.unwatchThread : ui.chat.watchThread}
            title={
              following
                ? ui.chat.projectSpace.unfollowFolderHint
                : ui.chat.projectSpace.followFolderHint
            }
            onClick={() => {
              const next = !following;
              setFollowing(next);
              followMutation.mutate({ conversationId: card.conversationId, following: next });
            }}
            className="shrink-0 text-xs text-muted-foreground"
          >
            {following ? (
              <EyeOff className="size-4" strokeWidth={1.75} />
            ) : (
              <Eye className="size-4" strokeWidth={1.75} />
            )}
            {following ? ui.chat.unwatchThread : ui.chat.watchThread}
          </Button>
        ) : null}
        {canQuietWatch ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={joinMutation.isPending}
            aria-label={ui.chat.watchThread}
            title={
              card.kind === 'task'
                ? ui.chat.projectSpace.readOnlyTaskAutoJoinHint
                : ui.chat.projectSpace.readOnlyLetterAutoJoinHint
            }
            onClick={() => {
              joinMutation.mutate(card.conversationId, {
                onSuccess: () => toast.success(ui.chat.projectSpace.joinedDiscussionToast),
                onError: () => toast.error(ui.chat.projectSpace.joinDiscussionError),
              });
            }}
            className="shrink-0 text-xs text-muted-foreground"
          >
            <Eye className="size-4" strokeWidth={1.75} />
            {ui.chat.watchThread}
          </Button>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={onClose}
          aria-label={ui.common.close}
          className="shrink-0 text-muted-foreground"
        >
          <X className="size-4" strokeWidth={1.75} />
        </Button>
      </div>
      <div className="flex min-h-0 flex-1">
        <ConversationPane conversationId={card.conversationId} showAuthor />
      </div>
    </div>
  );
}

/**
 * Сплит «Лента» + выдвижная панель `ОБСУЖДЕНИЕ` (механика `ChannelView`:
 * полоса вкладок `header` сжимается вместе с лентой, чтобы шапка `h-10` панели
 * стояла на одной горизонтальной линии с `CardTabStrip`; ручка `w-3` справа
 * #1366, гейт `measured` #1367, `containerMoving` #65, `drill` < 640px, `Escape`).
 */
export function ProjectDiscussionSplit({
  projectId,
  activeCard,
  onClose,
  header,
  children,
}: {
  projectId: string;
  activeCard: ProjectFeedCard | null;
  onClose: () => void;
  /** Верхняя полоса вкладок (`CardTabStrip h-10`) внутри левой колонки. */
  header?: ReactNode;
  children: ReactNode;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  const [containerW, setContainerW] = useState(0);
  const [measured, setMeasured] = useState(false);
  const [containerMoving, setContainerMoving] = useState(false);
  const settleTimer = useRef(0);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onResize = () => {
      setContainerW(el.clientWidth);
      setMeasured(true);
      setContainerMoving(true);
      window.clearTimeout(settleTimer.current);
      settleTimer.current = window.setTimeout(() => setContainerMoving(false), 150);
    };
    onResize();
    const ro = new ResizeObserver(onResize);
    ro.observe(el);
    return () => {
      ro.disconnect();
      window.clearTimeout(settleTimer.current);
    };
  }, []);

  const maxW = containerW ? threadMaxW(containerW) : THREAD_MAX_W;
  const { width, onDividerDown, dragging } = usePaneWidth({
    storeKey: 'nodus-thread-w-v2',
    defaultW: THREAD_DEFAULT_W,
    minW: MIN_THREAD_W,
    maxW,
    paneRef,
  });

  const open = activeCard !== null;
  const side = open && isSideBySide(containerW);
  const effW = threadWidth(width, containerW || THREAD_MAX_W);
  const shownCard = usePresenceValue(side ? activeCard : null);

  useEffect(() => {
    if (!activeCard) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || hasOpenPopperLayer()) return;
      const dialogs = document.querySelectorAll('[role="dialog"]');
      if (dialogs.length > 0) {
        const top = dialogs[dialogs.length - 1];
        const mine = containerRef.current?.closest('[role="dialog"]') ?? null;
        if (top !== mine) return;
      }
      e.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [activeCard, onClose]);

  const drillOpen = open && measured && !side;

  return (
    <div ref={containerRef} className="relative flex h-full min-h-0 min-w-0 flex-1 overflow-hidden">
      <div className={cn('flex min-h-0 min-w-0 flex-1 flex-col', drillOpen && 'hidden')}>
        {header}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
      </div>

      {drillOpen && activeCard ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {header}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <DiscussionBody projectId={projectId} card={activeCard} drill onClose={onClose} />
          </div>
        </div>
      ) : null}

      <div
        className={cn('relative w-px shrink-0 bg-border transition-opacity', !side && 'opacity-0')}
      >
        {side ? (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={ui.common.resizePanel}
            title={ui.common.resizePanel}
            onPointerDown={onDividerDown}
            className="absolute inset-y-0 left-0 z-10 w-3 cursor-col-resize"
          />
        ) : null}
      </div>

      <div
        ref={paneRef}
        aria-hidden={!side}
        inert={!side}
        style={{ width: side ? effW : 0 }}
        className={cn(
          'relative flex h-full shrink-0 overflow-hidden',
          !dragging && !containerMoving && DRAWER_WIDTH_TRANSITION,
        )}
      >
        {measured && shownCard ? (
          <div
            style={{ width: dragging ? '100%' : effW }}
            className="flex h-full shrink-0 flex-col"
          >
            <DiscussionBody
              projectId={projectId}
              card={shownCard}
              drill={false}
              onClose={onClose}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}
