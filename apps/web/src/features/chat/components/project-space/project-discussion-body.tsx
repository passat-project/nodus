import { ArrowLeft, Eye, EyeOff, SquareArrowOutUpRight, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ui, type ProjectFeedCard } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { toast } from 'sonner';

import { useOpenCard } from '../../../../app/shell/use-card-stack.js';
import { ConversationPane } from '../../../../shared/chat/conversation-pane.js';
import {
  useConversationById,
  useFollowConversation,
  useJoinConversation,
} from '../../../../shared/chat/project-space-queries.js';
import { ThreadPane } from '../../../../shared/chat/thread-pane.js';

/** Тело открытой панели `ОБСУЖДЕНИЕ`: `ThreadPane` для поста Канала или `ConversationPane` для остальных веток (#456). */
export function ProjectDiscussionBody({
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
        key={card.rootMessageId}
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
              followMutation.mutate(
                { conversationId: card.conversationId, following: next },
                {
                  onError: () => {
                    setFollowing(!next);
                    toast.error(ui.common.saveError);
                  },
                },
              );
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
