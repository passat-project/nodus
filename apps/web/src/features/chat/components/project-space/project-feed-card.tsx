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
import { formatTime, withoutPatronymic } from '../../../../shared/lib/format.js';
import { personTone } from '../../../../shared/ui/person-tone.js';
import { NodeKindTile } from '../../../../shared/ui/node-kind-icon.js';

/** Компактная иконка типа ветки (16px) — строго по центру первой строки заголовка (`leading-5`). */
function KindIcon({ card }: { card: ProjectFeedCard }) {
  if (card.kind === 'project_node' && card.nodeKind) {
    return (
      <NodeKindTile
        icon={card.nodeKind.icon}
        color={card.nodeKind.color}
        className="size-4 rounded"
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
  return <Icon className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />;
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

/**
 * Компактная карточка одной ветки в общей «Ленте» проекта (#456, #1761):
 * 1 ветка = 1 карточка `bubble-in`, одна плотная строка шапки (иконка + название
 * до 2 строк + статус + приоритетный бейдж), без слова «Задача» и номера; при наличии
 * `projectLabel` — одна тихая строка полного названия проекта под заголовком;
 * внизу — штатная полоса `ThreadStrip` с `+N новых` и тумблер `Обсудить →`.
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
  const totalUnread = card.isMember
    ? card.unread.urgent + card.unread.important + card.unread.normal + card.unread.quiet
    : 0;
  // В шапке оставляем только приоритетные индикаторы (молния/красный), чтобы не дублировать
  // обычные и тихие непрочитанные — их точное число показывает `ThreadStrip` снизу (#1761).
  const showHeaderPriority = card.isMember && (card.unread.urgent > 0 || card.unread.important > 0);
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
        {/* Шапка ветки: 1 плотная строка (иконка по центру 1-й строки + название + статус/приоритет). */}
        <button
          type="button"
          onClick={() => onToggleDiscussion(card)}
          className="block w-full px-3 pt-2 pb-1.5 text-left"
        >
          <span className="flex w-full items-start gap-2">
            {/* size-4 (16px) + mt-[2px] = математический центр первой строки заголовка (leading-5 = 20px). */}
            <span className="mt-[2px] shrink-0" aria-label={kindLabel(card.kind)}>
              <KindIcon card={card} />
            </span>
            <span
              className="line-clamp-2 min-w-0 flex-1 text-sm font-medium leading-5 text-foreground"
              title={card.title}
            >
              {card.title}
            </span>
            {card.entityStatus || showHeaderPriority ? (
              <span className="flex shrink-0 items-center gap-1.5">
                {card.entityStatus ? (
                  <span className="inline-flex h-[20px] shrink-0 items-center rounded bg-muted px-1.5 text-[11px] font-medium text-muted-foreground">
                    <span className="optical-center">{card.entityStatus}</span>
                  </span>
                ) : null}
                {showHeaderPriority ? <PriorityCountBadge unread={card.unread} size="sm" /> : null}
              </span>
            ) : null}
          </span>
          {/* Только если есть проект — одна тихая строка с компактной иконкой папки (#1761). */}
          {card.projectLabel ? (
            <span
              className="mt-0.5 flex items-center gap-1.5 pl-6 text-xs leading-snug text-muted-foreground"
              title={card.projectLabel}
            >
              <Folder className="size-3 shrink-0 opacity-75" strokeWidth={1.75} />
              <span className="min-w-0 flex-1 break-words">{card.projectLabel}</span>
            </span>
          ) : null}
        </button>

        {/* Превью 1–2 последних живых сообщений ветки. */}
        <div className="space-y-1 px-3 pb-2">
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
            unreadCount={totalUnread}
          />
          <ThreadStripEnter surface={surface} open={open} />
        </button>
      </article>
    </div>
  );
}
