import { ArrowLeft, Bell, BellOff, ExternalLink, X } from 'lucide-react';
import { ui, type ConversationListItem } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { useOpenCard } from '../../../../app/shell/use-card-stack.js';
import { useAuthStore } from '../../../../shared/auth-store.js';
import { useUpdateConversation } from '../../../../shared/chat/conversation-actions.js';
import { ConversationPane } from '../../../../shared/chat/conversation-pane.js';
import { isConversationEffectivelyMuted } from '../../../../shared/chat/conversations.js';
import { conversationTitle } from '../../lib/conversations.js';

/**
 * Выдвижная панель обсуждения выбранной задачи или письма во вкладках «Задачи»/«Письма»
 * пространства проекта (#1510): шапка `h-10` с номером, названием, локальным мьютом,
 * переходом в карточку (`↗ Открыть`) и `×`, ниже — штатный `ConversationPane`.
 */
export function ProjectEntityDiscussionPane({
  conversation,
  kind,
  drill,
  onClose,
}: {
  conversation: ConversationListItem;
  kind: 'task' | 'letter';
  drill: boolean;
  onClose: () => void;
}) {
  const openCard = useOpenCard();
  const meId = useAuthStore((s) => s.user?.id);
  const updateConversation = useUpdateConversation();
  const isMuted = isConversationEffectivelyMuted(conversation);
  const title =
    conversation.task?.title ??
    conversation.letter?.subject ??
    conversationTitle(conversation, meId);
  const code = conversation.task
    ? `№ ${conversation.task.number}`
    : conversation.letter?.regNumber || null;
  const entityId = conversation.task?.id ?? conversation.letter?.id ?? null;

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-card">
      <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-border bg-card px-3">
        {drill ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={onClose}
            aria-label={ui.common.back}
            className="shrink-0"
          >
            <ArrowLeft className="size-4" strokeWidth={1.75} />
          </Button>
        ) : null}
        {code && !title.startsWith(code) ? (
          <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
            {code}
          </span>
        ) : null}
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground" title={title}>
          {title}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={updateConversation.isPending}
          aria-label={
            isMuted
              ? ui.chat.projectSpace.unmuteConversationHint
              : ui.chat.projectSpace.muteConversationHint
          }
          title={
            isMuted
              ? ui.chat.projectSpace.unmuteConversationHint
              : ui.chat.projectSpace.muteConversationHint
          }
          onClick={() =>
            updateConversation.mutate({
              id: conversation.id,
              body: { muted: !isMuted },
            })
          }
          className="shrink-0 text-muted-foreground"
        >
          {isMuted ? (
            <BellOff className="size-4" strokeWidth={1.75} />
          ) : (
            <Bell className="size-4" strokeWidth={1.75} />
          )}
        </Button>
        {entityId ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={kind === 'task' ? ui.chat.openTask : ui.chat.openLetter}
            title={kind === 'task' ? ui.chat.openTask : ui.chat.openLetter}
            onClick={() => openCard({ kind, id: entityId })}
            className="shrink-0 text-muted-foreground"
          >
            <ExternalLink className="size-4" strokeWidth={1.75} />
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
        <ConversationPane conversationId={conversation.id} conversation={conversation} showAuthor />
      </div>
    </div>
  );
}
