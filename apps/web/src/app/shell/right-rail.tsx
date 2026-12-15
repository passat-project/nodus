import { Pin } from 'lucide-react';
import { useMemo } from 'react';
import { ui, type ConversationListItem } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { useConversations } from '../../features/chat/api/chat-api.js';
import { conversationTitle, isNotesConversation } from '../../features/chat/lib/conversations.js';
import { useAuthStore } from '../../shared/auth-store.js';
import { conversationAvatarUrl, directPeer } from '../../shared/chat/conversations.js';
import { PriorityCountBadge, hasAnyUnread } from '../../shared/chat/priority-count-badge.js';
import { UserPresenceDot } from '../../shared/socket/presence-dot.js';
import { CompanyChatGlyph } from '../../shared/ui/company-chat-glyph.js';
import { NotesGlyph } from '../../shared/ui/notes-glyph.js';
import { PersonAvatar } from '../../shared/ui/person-avatar.js';
import { uiPx } from '../../shared/ui/ui-scale.js';
import { useRailHidden } from './rail-visibility.js';
import type { SourceRect } from './slider-panel.js';
import { useCardStack, useOpenCard, useReplaceTopCard } from './use-card-stack.js';

/** Ширина полосы аватарок. Экспортируется для карточек-слайдеров: их правый
 *  край = правый край мягкой рамы = левый край полосы (единая геометрия шелла).
 *  Раскрытие полосы имён (40⇄192) убрано (вердикт владельца 16.11.2026);
 *  кнопка агента внизу полосы убрана (#1021, решение владельца 24.11.2026):
 *  вход в ассистента — кнопкой-роботом в топбаре, полоса — только список
 *  бесед до самого низа (служебный градиент-затухание над кнопкой убран
 *  вместе с ней). */
export const EDGE_W_COLLAPSED = uiPx(40);

/** Приоритетная сортировка экспресс-рейки (#1511):
 *  «Избранное» всегда сверху → закреплённые → срочные → важные (красные) →
 *  обычные (серые) → тихие (точка) → прочитанные; внутри яруса — по активности. */
function sortRightRail(
  conversations: ConversationListItem[],
  meId: string | null | undefined,
): ConversationListItem[] {
  const tierOf = (c: ConversationListItem): number => {
    if (isNotesConversation(c, meId)) return 0;
    if (c.pinned) return 1;
    if (!c.snoozed && (c.unread?.urgent ?? 0) > 0) return 2;
    if (!c.snoozed && (c.unread?.important ?? 0) > 0) return 3;
    if (!c.snoozed && (c.unread?.normal ?? 0) > 0) return 4;
    if (!c.snoozed && (c.unread?.quiet ?? 0) > 0) return 5;
    return 6;
  };
  const activityAt = (c: ConversationListItem): string | null =>
    c.lastActivityAt ?? c.lastMessage?.createdAt ?? null;
  return [...conversations].sort((a, b) => {
    const diff = tierOf(a) - tierOf(b);
    if (diff !== 0) return diff;
    const ta = activityAt(a);
    const tb = activityAt(b);
    if (ta === null && tb === null) return 0;
    if (ta === null) return 1;
    if (tb === null) return -1;
    return tb.localeCompare(ta);
  });
}

/** Маркеры типа беседы на аватарках полосы УБРАНЫ (вердикт владельца
 *  15.09.2026: «закрывают почти 30 процентов аватарки»); тип читается
 *  названием и аватаркой, как в экспресс-панели Битрикс24. */
function ChatRailRow({
  conversation,
  meId,
  onOpen,
}: {
  conversation: ConversationListItem;
  meId: string | null | undefined;
  onOpen: (conversationId: string, sourceRect: SourceRect) => void;
}) {
  const notes = isNotesConversation(conversation, meId);
  const showUnread = !conversation.snoozed && hasAnyUnread(conversation.unread);
  const hasUrgent = showUnread && (conversation.unread?.urgent ?? 0) > 0;
  const peer = conversation.type === 'direct' && !notes ? directPeer(conversation, meId) : null;
  const avatar = notes ? (
    <NotesGlyph className="size-7" />
  ) : conversation.systemKey && !conversation.avatarUrl ? (
    <CompanyChatGlyph systemKey={conversation.systemKey} className="size-7" />
  ) : (
    <PersonAvatar
      name={conversationTitle(conversation, meId)}
      avatarUrl={conversationAvatarUrl(conversation, meId)}
      className="size-7"
      // Подсказку уже несёт строка — второй title на аватарке не нужен.
      title=""
    />
  );

  return (
    <button
      type="button"
      onClick={(event) => onOpen(conversation.id, event.currentTarget.getBoundingClientRect())}
      // Подсказка на всей строке (#728): в свёрнутой полосе названия не видно,
      // и владелец просил, чтобы при наведении читались имя и фамилия.
      title={conversationTitle(conversation, meId)}
      className="flex h-10 w-full shrink-0 items-center justify-center rounded-md text-left hover:bg-accent"
    >
      <span className="relative inline-flex shrink-0 items-center justify-center">
        {hasUrgent ? (
          <span
            data-slot="urgent-avatar-ring"
            role="status"
            aria-label={ui.chat.projectSpace.urgentUnreadHint}
            className="urgent-avatar-ring inline-flex aspect-square items-center justify-center rounded-full p-[4px]"
          >
            <span className="relative z-10 inline-flex rounded-full ring-[1.5px] ring-[var(--edge-solid)] dark:ring-background">
              {avatar}
            </span>
          </span>
        ) : (
          avatar
        )}
        {/* Закреплённый чат: мини-скрепка в левом верхнем углу (не пересекается со счётчиком и онлайном). */}
        {conversation.pinned && !notes ? (
          <span
            aria-label={ui.chat.convMenuPin}
            className="absolute -top-1 -left-1 inline-flex size-3.5 items-center justify-center rounded-full bg-background text-muted-foreground"
          >
            <Pin className="size-2.5" strokeWidth={2} />
          </span>
        ) : null}
        {/* Разведение углов по модели Битрикс24 (#1225, #1511):
            срочные — только жирный фиолетово-индиго градиентный ободок без счётчика;
            остальные — 3 уровня (красный / плотный серый / тихая точка). */}
        {!hasUrgent && showUnread ? (
          <PriorityCountBadge
            unread={conversation.unread}
            size="xs"
            className="absolute -top-1 -right-1 ring-[1.5px] ring-background"
          />
        ) : null}
        {peer ? <UserPresenceDot userId={peer.id} size="sm" ring="background" /> : null}
      </span>
    </button>
  );
}

/**
 * Служебная полоса = ЭКСПРЕСС-МЕССЕНДЖЕР (вердикт владельца 15.09.2026, #1511):
 * ВСЕ беседы мессенджера КРОМЕ чатов задач и писем, порядок — `sortRightRail`
 * («Избранное» → закреплённые → срочные → красные → серые → тихие → прочитанные),
 * непрочитанные — 4-уровневый индикатор на аватарке (вращающийся ободок для срочных). Клик —
 * ПОЛНОЭКРАННАЯ карточка мессенджера поверх текущего стека (подменяет открытую).
 * На самом модуле мессенджер (/chat) полоса скрыта — правило `useRailHidden`.
 * Свой СКРЫТЫЙ скролл (data-no-scrollbar). Полоса живёт ЗА ПРЕДЕЛАМИ мягкой
 * рамы — в правом периметре, на его тоне и БЕЗ вертикальных границ.
 *
 * Кнопка агента внизу полосы УБРАНА (#1021, решение владельца 24.11.2026):
 * вход в окно ассистента — роботом в топбаре (или Ctrl+J).
 */
export function RightRail() {
  const { data } = useConversations();
  const me = useAuthStore((s) => s.user);
  const stack = useCardStack();
  const openCard = useOpenCard();
  const replaceTop = useReplaceTopCard();
  const hidden = useRailHidden();

  // Клик по беседе — ПОЛНОЭКРАННАЯ карточка мессенджера поверх текущего стека:
  // карточка мессенджера уже открыта — ПОДМЕНЯЕМ беседу без ремаунта панели.
  function showChat(conversationId: string, sourceRect: SourceRect) {
    const ref = { kind: 'messenger' as const, id: conversationId };
    const top = stack[stack.length - 1];
    if (top?.kind === 'messenger') replaceTop(ref);
    else openCard(ref, sourceRect);
  }

  // Экспресс-лента: все беседы КРОМЕ чатов задач и писем; «Избранное» → закрепы → приоритет уведомлений (#1511).
  const chats = useMemo(() => {
    const items = data?.items ?? [];
    const railChats = items.filter((c) => c.type !== 'task' && c.type !== 'letter');
    return sortRightRail(railChats, me?.id);
  }, [data?.items, me?.id]);

  return (
    <aside
      aria-hidden={hidden || undefined}
      className={cn(
        // mr-2 — щель периметра справа от полосы (8px до края вьюпорта); при
        // скрытии колонка ужимается в w-0, щель остаётся — рама расширяется до
        // края периметра без скачка отступов (модуль мессенджер /chat).
        'relative mr-2 flex shrink-0 flex-col pt-2 transition-[width,opacity] duration-200 ease-out',
        hidden ? 'pointer-events-none w-0 overflow-hidden opacity-0' : 'w-10',
      )}
    >
      {/* Список бесед до самого низа: кнопки агента больше нет (#1021) —
          и служебного градиента-затухания над ней тоже (он существовал
          только ради мягкой посадки списка на кнопку). */}
      <div
        data-no-scrollbar
        className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto pt-1 pb-1"
      >
        {chats.map((conversation) => (
          <ChatRailRow
            key={conversation.id}
            conversation={conversation}
            meId={me?.id}
            onOpen={showChat}
          />
        ))}
      </div>
    </aside>
  );
}
