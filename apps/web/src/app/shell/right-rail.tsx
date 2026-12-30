import { Pin } from 'lucide-react';
import { useMemo } from 'react';
import { ui, type ConversationListItem, type PresenceStatus } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { usePresence } from '../../features/directory/api/presence.js';
import { isDomainMocked } from '../../shared/api/api-mock-config.js';
import { useModuleEnabled } from '../../shared/api/module-available.js';
import { useAuthStore } from '../../shared/auth-store.js';
import { useScopedConversations } from '../../shared/chat/chat-queries.js';
import {
  conversationAvatarUrl,
  conversationTitle,
  directPeer,
  isConversationEffectivelyMuted,
  isNotesConversation,
} from '../../shared/chat/conversations.js';
import { PriorityCountBadge, hasAnyUnread } from '../../shared/chat/priority-count-badge.js';
import { UnreadReactionBadge } from '../../shared/chat/unread-reaction-badge.js';
import { PresenceDot } from '../../shared/socket/presence-dot.js';
import { usePresenceStore } from '../../shared/socket/presence-store.js';
import { CompanyChatGlyph } from '../../shared/ui/company-chat-glyph.js';
import { NotesGlyph } from '../../shared/ui/notes-glyph.js';
import { PersonAvatar } from '../../shared/ui/person-avatar.js';
import { uiPx } from '../../shared/ui/ui-scale.js';
import { useRailHidden } from './rail-visibility.js';
import { sortRightRailConversations } from './right-rail-sort.js';
import type { SourceRect } from './slider-panel.js';
import { useCardStack, useOpenCard, useReplaceTopCard } from './use-card-stack.js';

/** Карта живых статусов присутствия по идентификатору сотрудника (`offline` в карте не хранится). */
type PresenceStatusMap = Record<string, 'online' | 'away' | undefined>;

/** Ширина полосы аватарок. Экспортируется для карточек-слайдеров: их правый
 *  край = правый край мягкой рамы = левый край полосы (единая геометрия шелла).
 *  Раскрытие полосы имён (40⇄192) убрано (вердикт владельца 16.11.2026);
 *  кнопка агента внизу полосы убрана (#1021, решение владельца 24.11.2026):
 *  вход в ассистента — кнопкой-роботом в топбаре, полоса — только список
 *  бесед до самого низа (служебный градиент-затухание над кнопкой убран
 *  вместе с ней). */
export const EDGE_W_COLLAPSED = uiPx(40);

/** Строка экспресс-панели (существующая беседа из области `scope=chats`).
 *  Маркеры типа беседы на аватарках полосы УБРАНЫ (вердикт владельца 15.09.2026):
 *  тип читается названием и аватаркой, как в экспресс-панели Битрикс24. */
function ChatRailRow({
  conversation,
  meId,
  presenceStatus,
  onSelect,
}: {
  conversation: ConversationListItem;
  meId: string | null | undefined;
  presenceStatus: PresenceStatus | null;
  onSelect: (conversationId: string, sourceRect: SourceRect) => void;
}) {
  const title = conversationTitle(conversation, meId);
  const notes = isNotesConversation(conversation, meId);
  const showUnread = hasAnyUnread(conversation.unread);
  const hasUrgent = showUnread && (conversation.unread?.urgent ?? 0) > 0;

  const avatar = notes ? (
    <NotesGlyph className="size-7" />
  ) : conversation.systemKey && !conversation.avatarUrl ? (
    <CompanyChatGlyph systemKey={conversation.systemKey} className="size-7" />
  ) : (
    <PersonAvatar
      name={title}
      avatarUrl={conversationAvatarUrl(conversation, meId)}
      className="size-7"
      // Подсказку уже несёт строка — второй title на аватарке не нужен.
      title=""
    />
  );

  return (
    <button
      type="button"
      onClick={(event) => onSelect(conversation.id, event.currentTarget.getBoundingClientRect())}
      // Подсказка на всей строке (#728): в свёрнутой полосе названия не видно,
      // и владелец просил, чтобы при наведении читались имя и фамилия.
      title={title}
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
        <UnreadReactionBadge
          variant="rail"
          count={conversation.unreadReactionsCount}
          muted={isConversationEffectivelyMuted(conversation)}
        />
        {presenceStatus ? (
          <PresenceDot status={presenceStatus} size="sm" ring="background" />
        ) : null}
      </span>
    </button>
  );
}

/**
 * Служебная полоса = ЭКСПРЕСС-МЕССЕНДЖЕР (#1511, #1760):
 * те же беседы, что и во вкладке «Чаты» (`scope=chats`: личные, групповые и
 * общие каналы без проекта — без чатов задач, писем, проектных чатов и без
 * коллег без переписки). Порядок — `sortRightRailConversations`:
 * `Избранное → закреплённые → срочные → черновики → остальные по дате активности`.
 * Статус присутствия (`online`/`away`/`offline`) отображается точкой на аватарке
 * личного чата, но на порядок списка не влияет. Непрочитанные — 4-уровневый
 * индикатор (вращающийся ободок для срочных). Клик — полноэкранная карточка
 * мессенджера поверх текущего стека (подменяет открытую).
 * На самом модуле мессенджер (/chat) полоса скрыта — правило `useRailHidden`.
 * Свой скрытый скролл (`data-no-scrollbar`). Полоса живёт за пределами мягкой
 * рамы — в правом периметре, на его тоне и без вертикальных границ.
 */
export function RightRail() {
  const chatEnabled = useModuleEnabled('chat', 'chat');
  const { data } = useScopedConversations('chats');
  const { data: mockPresence } = usePresence();
  const wsStatuses = usePresenceStore((s) => s.statuses);
  const me = useAuthStore((s) => s.user);
  const stack = useCardStack();
  const openCard = useOpenCard();
  const replaceTop = useReplaceTopCard();
  const hidden = useRailHidden() || !chatEnabled;

  // Живые статусы из WS-стора (или из REST-моков при включённом моке справочника).
  const presenceStatuses = useMemo<PresenceStatusMap>(() => {
    if (!isDomainMocked('directory') || !mockPresence) return wsStatuses;
    const map: PresenceStatusMap = {};
    for (const item of mockPresence) {
      if (item.status === 'online' || item.status === 'away') {
        map[item.user.id] = item.status;
      }
    }
    return map;
  }, [mockPresence, wsStatuses]);

  // Клик по беседе — полноэкранная карточка мессенджера поверх текущего стека:
  // карточка мессенджера уже открыта — подменяем беседу без ремаунта панели.
  function showChat(conversationId: string, sourceRect: SourceRect) {
    const ref = { kind: 'messenger' as const, id: conversationId };
    const top = stack[stack.length - 1];
    if (top?.kind === 'messenger') replaceTop(ref);
    else openCard(ref, sourceRect);
  }

  // Экспресс-лента повторяет вкладку «Чаты» (`scope=chats`) с «Избранным» наверху.
  const conversations = useMemo(() => {
    if (!chatEnabled) return [];
    const items = data?.pages.flatMap((page) => page.items) ?? [];
    return sortRightRailConversations(items, me?.id);
  }, [chatEnabled, data, me?.id]);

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
      <div
        data-no-scrollbar
        className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto pt-1 pb-1"
      >
        {conversations.map((conversation) => {
          const notes = isNotesConversation(conversation, me?.id);
          const peer =
            conversation.type === 'direct' && !notes ? directPeer(conversation, me?.id) : null;
          const presenceStatus = peer ? (presenceStatuses[peer.id] ?? 'offline') : null;
          return (
            <ChatRailRow
              key={conversation.id}
              conversation={conversation}
              meId={me?.id}
              presenceStatus={presenceStatus}
              onSelect={showChat}
            />
          );
        })}
      </div>
    </aside>
  );
}
