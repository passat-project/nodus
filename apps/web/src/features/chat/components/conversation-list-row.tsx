import { BellOff, Clock, EyeOff, Pin, VolumeX } from 'lucide-react';
import type { ConversationListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { AbsenceBadge } from '../../../shared/absences/absence-badge.js';
import { UserDeactivatedBadge } from '../../../shared/ui/user-deactivated-badge.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { ConversationAvatar } from '../../../shared/chat/conversation-avatar.js';
import {
  directPeer,
  isConversationEffectivelyMuted,
  isConversationSoundOnly,
} from '../../../shared/chat/conversations.js';
import { chatConversationUrl } from '../../../shared/chat/messenger-nav.js';
import { PriorityCountBadge, hasAnyUnread } from '../../../shared/chat/priority-count-badge.js';
import { ReadTicks } from '../../../shared/chat/read-ticks.js';
import { UnreadReactionBadge } from '../../../shared/chat/unread-reaction-badge.js';
import { isSystemLogKind } from '../../../shared/chat/system-log-collapse.js';
import { isDesktopShell } from '../../../shared/desktop/desktop-bridge.js';
import { formatListTimestamp } from '../../../shared/lib/format.js';
import { openInNewTab } from '../../../shared/lib/tab-bridge.js';
import { conversationTitle, isNotesConversation } from '../lib/conversations.js';
import { ConversationMenu } from './conversation-menu.js';
import { ConversationRowPreview } from './conversation-row-preview.js';

/**
 * Одна строка списка бесед мессенджера (механика Telegram + рамка закрепов #96):
 * поддерживает компактный ритм поиска (`size-9`), галки прочтения (#799),
 * бейдж закрытой задачи/письма, статусы мьюта/отложки/скрытия и middle-click.
 */
export function ConversationListRow({
  conversation,
  activeId,
  compact = false,
  inPinnedArea = false,
  onSelect,
}: {
  conversation: ConversationListItem;
  activeId?: string;
  compact?: boolean;
  inPinnedArea?: boolean;
  onSelect: (conversation: ConversationListItem) => void;
}) {
  const meId = useAuthStore((s) => s.user?.id);
  const active = conversation.id === activeId;
  const last = conversation.lastMessage;
  // Актуальное время строки (#215, #1955): для канала с ответом в наблюдаемом треде
  // и «Избранного» с закладкой совпадает с осью сортировки `lastActivityAt`.
  const activityAt = conversation.lastActivityAt ?? last?.createdAt ?? null;
  // Галки «отправлено/прочитано» (#799, модель Telegram): только у СВОЕГО
  // последнего сообщения. Чужое последнее, удалённое, «Заметки» и черновик —
  // без галок; в одиночной беседе `membersCount === 1` вторая галка не горит.
  const showTicks =
    last !== null &&
    meId !== undefined &&
    !isSystemLogKind(last) &&
    last.author.id === meId &&
    last.deletedAt === null &&
    !conversation.draft?.text &&
    !isNotesConversation(conversation, meId);
  const read = last !== null && last.readAt !== null && conversation.membersCount > 1;

  return (
    <ConversationMenu conversation={conversation}>
      <button
        type="button"
        data-row
        onClick={() => onSelect(conversation)}
        // Средний клик — беседа в НОВОЙ вкладке портала (#1038, фон; только
        // в оболочке: в браузере у кнопки штатного middle-click нет).
        onMouseDown={(event) => {
          if (isDesktopShell() && event.button === 1) event.preventDefault();
        }}
        onAuxClick={(event) => {
          if (!isDesktopShell() || event.button !== 1) return;
          event.preventDefault();
          // Вкладка — по типу беседы (#1062): чат задачи сразу на своём списке.
          openInNewTab(chatConversationUrl(conversation.id, { type: conversation.type }), {
            focus: false,
          });
        }}
        aria-current={active}
        className={cn(
          'flex items-start rounded-lg text-left transition-colors [contain-intrinsic-size:auto_4.25rem] [content-visibility:auto] hover:bg-accent/40',
          compact ? 'gap-2.5 py-2' : 'gap-3 py-3 md:py-2.5',
          inPinnedArea
            ? 'w-full rounded-[calc(var(--radius-xl)-1px)] px-[calc(0.75rem-1px)]'
            : cn('mx-1 w-[calc(100%-0.5rem)]', compact ? 'px-2.5' : 'px-3'),
          active && 'bg-accent/60 hover:bg-accent/60',
        )}
      >
        <ConversationAvatar
          conversation={conversation}
          meId={meId}
          className={compact ? 'mt-0.5 size-9' : 'mt-0.5 size-12 md:size-10'}
          presenceRing={active ? 'accent' : 'card'}
        />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-2">
            <span className="flex min-w-0 items-center gap-1">
              <span className="truncate text-[15px] leading-snug font-medium md:text-sm md:leading-normal">
                {conversationTitle(conversation, meId)}
              </span>
              {conversation.entityClosed ? (
                <span className="inline-flex h-5 shrink-0 items-center rounded bg-muted px-1.5 text-[11px] leading-none font-medium text-muted-foreground">
                  {conversation.type === 'letter'
                    ? ui.chat.projectSpace.closedLetterBadge
                    : ui.chat.projectSpace.closedTaskBadge}
                </span>
              ) : null}
              {conversation.type === 'direct' ? (
                <>
                  <UserDeactivatedBadge user={directPeer(conversation, meId)} />
                  <AbsenceBadge userId={directPeer(conversation, meId)?.id} />
                </>
              ) : null}
              {conversation.pinned ? (
                <Pin
                  aria-label={ui.chat.convMenuPin}
                  className="size-3 shrink-0 text-muted-foreground"
                  strokeWidth={1.75}
                />
              ) : null}
              {isConversationEffectivelyMuted(conversation) ? (
                <BellOff
                  aria-label={ui.chat.convMenuMute}
                  className="size-3 shrink-0 text-muted-foreground"
                  strokeWidth={1.75}
                >
                  {conversation.mutedUntil ? (
                    <title>
                      {`${ui.chat.convMenuMutedUntilPrefix} ${new Date(
                        conversation.mutedUntil,
                      ).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`}
                    </title>
                  ) : null}
                </BellOff>
              ) : isConversationSoundOnly(conversation) ? (
                <VolumeX
                  aria-label={ui.chat.convMenuMuteSoundOnly}
                  className="size-3 shrink-0 text-muted-foreground"
                  strokeWidth={1.75}
                >
                  <title>{ui.chat.convMenuMuteSoundOnly}</title>
                </VolumeX>
              ) : null}
              {conversation.snoozed ? (
                <Clock
                  aria-label={ui.chat.convMenuViewLater}
                  className="size-[0.8rem] shrink-0 text-warning"
                  strokeWidth={2}
                >
                  <title>{ui.chat.convMenuViewLater}</title>
                </Clock>
              ) : null}
              {conversation.hidden ? (
                <EyeOff
                  aria-label={ui.chat.convHiddenMark}
                  className="size-3 shrink-0 text-muted-foreground"
                  strokeWidth={1.75}
                >
                  <title>{ui.chat.convHiddenMark}</title>
                </EyeOff>
              ) : null}
            </span>
            {activityAt ? (
              <span className="flex shrink-0 flex-row-reverse items-center gap-1 text-muted-foreground">
                <span className="shrink-0 whitespace-nowrap font-mono text-label-sm tabular-nums">
                  {formatListTimestamp(activityAt)}
                </span>
                {showTicks ? <ReadTicks read={read} /> : null}
              </span>
            ) : null}
          </span>
          <span className="mt-0.5 flex items-center justify-between gap-2">
            <ConversationRowPreview conversation={conversation} />
            {(!conversation.hidden && (conversation.unreadReactionsCount ?? 0) > 0) ||
            hasAnyUnread(conversation.unread) ? (
              <span className="flex shrink-0 items-center gap-1.5">
                {!conversation.hidden ? (
                  <UnreadReactionBadge
                    count={conversation.unreadReactionsCount}
                    muted={isConversationEffectivelyMuted(conversation)}
                  />
                ) : null}
                {hasAnyUnread(conversation.unread) ? (
                  <PriorityCountBadge unread={conversation.unread} size="sm" />
                ) : null}
              </span>
            ) : null}
          </span>
        </span>
      </button>
    </ConversationMenu>
  );
}
