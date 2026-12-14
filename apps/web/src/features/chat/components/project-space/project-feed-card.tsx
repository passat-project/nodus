import {
  BarChart2,
  Folder,
  ListTodo,
  Mail,
  Megaphone,
  MessageSquare,
  Paperclip,
  Zap,
} from 'lucide-react';
import {
  stripMentionTokens,
  stripRichTextToPlain,
  ui,
  type ProjectFeedCard,
  type ProjectFeedCardKind,
} from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { useFlashStore } from '../../../../shared/chat/jump-store.js';
import { messageSurface } from '../../../../shared/chat/message-surface.js';
import { InlineEntityText } from '../../../../shared/chat/message-text.js';
import { ThreadStrip, ThreadStripEnter } from '../../../../shared/chat/post-thread-strip.js';
import { PriorityCountBadge, hasAnyUnread } from '../../../../shared/chat/priority-count-badge.js';
import { formatTime, plural, withoutPatronymic } from '../../../../shared/lib/format.js';
import { personTone } from '../../../../shared/ui/person-tone.js';
import { NodeKindTile } from '../../../../shared/ui/node-kind-icon.js';

/** Иконка и короткий ярлык типа ветки в шапке карточки «Ленты». */
function KindIcon({ card }: { card: ProjectFeedCard }) {
  if (card.kind === 'project_node' && card.nodeKind) {
    return (
      <NodeKindTile
        icon={card.nodeKind.icon}
        color={card.nodeKind.color}
        className="size-5 rounded"
      />
    );
  }
  const icons: Record<ProjectFeedCardKind, typeof Megaphone> = {
    channel_post: Megaphone,
    project_chat: MessageSquare,
    project_node: Folder,
    task: ListTodo,
    letter: Mail,
  };
  const Icon = icons[card.kind];
  return (
    <span className="flex size-5 shrink-0 items-center justify-center rounded bg-muted text-muted-foreground">
      <Icon className="size-3" strokeWidth={1.75} />
    </span>
  );
}

/** Текстовый ярлык типа ветки для карточки. */
function kindLabel(kind: ProjectFeedCardKind): string {
  switch (kind) {
    case 'channel_post':
      return ui.chat.projectSpace.feedKindChannel;
    case 'project_chat':
      return ui.chat.projectSpace.feedKindGeneral;
    case 'project_node':
      return ui.chat.projectSpace.feedKindFolder;
    case 'task':
      return ui.chat.projectSpace.feedKindTask;
    case 'letter':
      return ui.chat.projectSpace.feedKindLetter;
  }
}

/** Строка «Ещё N сообщений в обсуждении» по правилам русской морфологии. */
function moreMessagesLabel(count: number): string {
  const tpl = plural(count, [
    ui.chat.projectSpace.feedCardMoreOne,
    ui.chat.projectSpace.feedCardMoreFew,
    ui.chat.projectSpace.feedCardMoreMany,
  ]);
  return tpl.replace('{count}', String(count));
}

/**
 * Компактная карточка одной ветки в общей «Ленте» проекта (#456):
 * 1 ветка = 1 карточка `bubble-in`, ≤ 2 сообщений в превью, личный `PriorityCountBadge`
 * (чужие `readOnly` задачи лежат тихо без бейджа), внизу штатная полоса `ThreadStrip`
 * и тумблер `Обсудить →` / `Свернуть ←`.
 */
export function ProjectFeedCardView({
  card,
  open,
  onToggleDiscussion,
}: {
  card: ProjectFeedCard;
  open: boolean;
  onToggleDiscussion: (card: ProjectFeedCard) => void;
}) {
  const surface = messageSurface(false);
  // Сервер уже обнуляет `normal`/`quiet` для неотслеживаемых папок (`following=false`),
  // оставляя `urgent` (молния) и `important` (@упоминания/ответы) видимыми на карточке.
  const showUnread = card.isMember && hasAnyUnread(card.unread);
  const flashing = useFlashStore((s) => s.messageId === card.id);

  return (
    <div
      data-feed-card-id={card.id}
      data-seq={card.kind === 'channel_post' ? (card.rootSeq ?? undefined) : undefined}
      className={cn('-mx-2 rounded-xl px-2 py-1', flashing && 'message-flash')}
    >
      <article
        className={cn(
          'w-full max-w-2xl rounded-xl border border-border transition-colors',
          surface.fill,
          open && 'border-primary/60 ring-2 ring-primary/30',
        )}
      >
        {/* Шапка ветки: иконка, тип, номер/название, статус и личный счётчик. */}
        <button
          type="button"
          onClick={() => onToggleDiscussion(card)}
          className="flex w-full items-center gap-2 px-3 pt-2.5 pb-1.5 text-left"
        >
          <KindIcon card={card} />
          {card.kind !== 'project_chat' ? (
            <span className="shrink-0 text-xs font-medium text-muted-foreground">
              {kindLabel(card.kind)}
            </span>
          ) : null}
          {card.entityNumber && !card.title.startsWith(card.entityNumber) ? (
            <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
              {card.entityNumber}
            </span>
          ) : null}
          <span
            className="min-w-0 flex-1 truncate text-sm font-medium text-foreground"
            title={card.title}
          >
            {card.title}
          </span>
          {card.projectLabel ? (
            <span
              className="inline-flex h-5 max-w-44 shrink-0 items-center truncate rounded bg-muted px-1.5 text-[11px] leading-none font-medium text-muted-foreground"
              title={card.projectLabel}
            >
              {card.projectLabel}
            </span>
          ) : null}
          {card.entityStatus ? (
            <span className="inline-flex h-5 shrink-0 items-center rounded bg-muted px-1.5 text-[11px] leading-none font-medium text-muted-foreground">
              {card.entityStatus}
            </span>
          ) : null}
          {showUnread ? <PriorityCountBadge unread={card.unread} size="sm" /> : null}
        </button>

        {/* Превью 1–2 последних живых сообщений ветки. */}
        <div className="space-y-1.5 px-3 pb-2.5">
          {card.hiddenCount > 0 ? (
            <button
              type="button"
              onClick={() => onToggleDiscussion(card)}
              className="text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              {moreMessagesLabel(card.hiddenCount)}
            </button>
          ) : null}
          {card.previewMessages.map((msg) => (
            <div key={msg.id} className="flex items-baseline gap-2 text-sm leading-snug">
              <span
                className="shrink-0 text-xs font-semibold"
                style={{ color: personTone(msg.author.id) }}
              >
                {withoutPatronymic(msg.author.displayName)}
              </span>
              <span className="line-clamp-2 min-w-0 flex-1 text-foreground/90">
                {msg.urgent ? (
                  <Zap
                    className="mr-1 inline size-3 text-primary align-[-2px]"
                    fill="currentColor"
                    strokeWidth={0}
                  />
                ) : null}
                {msg.isPoll ? (
                  <BarChart2
                    className="mr-1 inline size-3 text-muted-foreground align-[-2px]"
                    strokeWidth={1.75}
                  />
                ) : null}
                {msg.text ? (
                  <InlineEntityText text={stripMentionTokens(stripRichTextToPlain(msg.text))} />
                ) : msg.hasAttachments ? (
                  ui.chat.notificationEmpty
                ) : (
                  ''
                )}
                {msg.hasAttachments && msg.text ? (
                  <Paperclip
                    className="ml-1 inline size-3 text-muted-foreground align-[-2px]"
                    strokeWidth={1.75}
                  />
                ) : null}
              </span>
              <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
                {formatTime(msg.createdAt)}
              </span>
            </div>
          ))}
        </div>

        {/* Нижняя полоса обсуждения: участники + счётчик + тумблер «Обсудить → / Свернуть ←». */}
        <button
          type="button"
          onClick={() => onToggleDiscussion(card)}
          className={cn(
            'flex h-8 w-full items-center gap-2 rounded-b-xl border-t border-border/50 px-3 transition-colors',
            'hover:bg-accent/35',
          )}
        >
          <ThreadStrip
            surface={surface}
            participants={card.participants}
            repliesCount={card.totalRepliesCount}
            lastReplyAt={card.at}
            threadUnread={showUnread}
          />
          <ThreadStripEnter surface={surface} open={open} />
        </button>
      </article>
    </div>
  );
}
