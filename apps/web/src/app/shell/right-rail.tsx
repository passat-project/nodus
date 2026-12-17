import { useQueryClient } from '@tanstack/react-query';
import { Pin } from 'lucide-react';
import { useEffect, useMemo, useRef } from 'react';
import { ui, type ConversationListItem, type PresenceStatus } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { useConversations } from '../../features/chat/api/chat-api.js';
import { isNotesConversation } from '../../features/chat/lib/conversations.js';
import { usePresence } from '../../features/directory/api/presence.js';
import { api } from '../../shared/api-client.js';
import { isDomainMocked } from '../../shared/api/api-mock-config.js';
import { toastApiError } from '../../shared/api/error-toast.js';
import { useModuleEnabled } from '../../shared/api/module-available.js';
import { useActiveUsersList } from '../../shared/api/users-list.js';
import { useAuthStore } from '../../shared/auth-store.js';
import {
  invalidateConversationLists,
  warmDirectConversationCache,
} from '../../shared/chat/conversation-list-invalidation.js';
import { conversationAvatarUrl } from '../../shared/chat/conversations.js';
import { PriorityCountBadge, hasAnyUnread } from '../../shared/chat/priority-count-badge.js';
import { PresenceDot } from '../../shared/socket/presence-dot.js';
import { usePresenceStore } from '../../shared/socket/presence-store.js';
import { CompanyChatGlyph } from '../../shared/ui/company-chat-glyph.js';
import { NotesGlyph } from '../../shared/ui/notes-glyph.js';
import { PersonAvatar } from '../../shared/ui/person-avatar.js';
import { uiPx } from '../../shared/ui/ui-scale.js';
import { useRailHidden } from './rail-visibility.js';
import {
  buildRightRailEntries,
  entryPresenceStatus,
  railEntryTitle,
  type PresenceStatusMap,
  type RightRailEntry,
} from './right-rail-sort.js';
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

/** Строка экспресс-панели (существующая беседа или активный сотрудник без личной беседы).
 *  Маркеры типа беседы на аватарках полосы УБРАНЫ (вердикт владельца 15.09.2026):
 *  тип читается названием и аватаркой, как в экспресс-панели Битрикс24. */
function ChatRailRow({
  entry,
  meId,
  presenceStatus,
  onSelect,
}: {
  entry: RightRailEntry;
  meId: string | null | undefined;
  presenceStatus: PresenceStatus | null;
  onSelect: (entry: RightRailEntry, sourceRect: SourceRect) => void;
}) {
  const title = railEntryTitle(entry, meId);
  const conversation = entry.kind === 'conversation' ? entry.conversation : null;
  const notes = conversation ? isNotesConversation(conversation, meId) : false;
  const showUnread = conversation
    ? !conversation.snoozed && hasAnyUnread(conversation.unread)
    : false;
  const hasUrgent = showUnread && (conversation?.unread?.urgent ?? 0) > 0;

  const avatar = notes ? (
    <NotesGlyph className="size-7" />
  ) : conversation?.systemKey && !conversation.avatarUrl ? (
    <CompanyChatGlyph systemKey={conversation.systemKey} className="size-7" />
  ) : (
    <PersonAvatar
      name={title}
      avatarUrl={
        conversation
          ? conversationAvatarUrl(conversation, meId)
          : entry.kind === 'user'
            ? entry.user.avatarUrl
            : null
      }
      className="size-7"
      // Подсказку уже несёт строка — второй title на аватарке не нужен.
      title=""
    />
  );

  return (
    <button
      type="button"
      onClick={(event) => onSelect(entry, event.currentTarget.getBoundingClientRect())}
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
        {conversation?.pinned && !notes ? (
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
        {!hasUrgent && showUnread && conversation ? (
          <PriorityCountBadge
            unread={conversation.unread}
            size="xs"
            className="absolute -top-1 -right-1 ring-[1.5px] ring-background"
          />
        ) : null}
        {presenceStatus ? (
          <PresenceDot status={presenceStatus} size="sm" ring="background" />
        ) : null}
      </span>
    </button>
  );
}

/**
 * Служебная полоса = ЭКСПРЕСС-МЕССЕНДЖЕР (вердикт владельца 15.09.2026, #1511, #1657):
 * ВСЕ беседы мессенджера КРОМЕ чатов задач и писем + активные сотрудники (`online` / `away`)
 * без созданного личного диалога. Порядок — `buildRightRailEntries`
 * («Избранное» → закреплённые → срочные → красные → серые → тихие → онлайн → отошёл → остальные),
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
  const chatEnabled = useModuleEnabled('chat', 'chat');
  const { data } = useConversations();
  const { data: activeUsersData } = useActiveUsersList({ enabled: chatEnabled });
  const { data: mockPresence } = usePresence();
  const wsStatuses = usePresenceStore((s) => s.statuses);
  const me = useAuthStore((s) => s.user);
  const queryClient = useQueryClient();
  const stack = useCardStack();
  const openCard = useOpenCard();
  const replaceTop = useReplaceTopCard();
  const hidden = useRailHidden() || !chatEnabled;
  // Актуальный стек карточек для асинхронного открытия личного диалога (защита от stale closure).
  const stackRef = useRef(stack);
  useEffect(() => {
    stackRef.current = stack;
  }, [stack]);
  // Идентификатор сотрудника в процессе открытия личного диалога (защита от повторного клика и гонок).
  const openingUserIdRef = useRef<string | null>(null);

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

  // Клик по беседе — ПОЛНОЭКРАННАЯ карточка мессенджера поверх текущего стека:
  // карточка мессенджера уже открыта — ПОДМЕНЯЕМ беседу без ремаунта панели.
  function showChat(conversationId: string, sourceRect: SourceRect) {
    const ref = { kind: 'messenger' as const, id: conversationId };
    const currentStack = stackRef.current;
    const top = currentStack[currentStack.length - 1];
    if (top?.kind === 'messenger') replaceTop(ref);
    else openCard(ref, sourceRect);
  }

  /** Создаёт или находит личный диалог с активным сотрудником, прогревает кэш и открывает карточку мессенджера. */
  async function openDirectUserChat(userId: string, sourceRect: SourceRect) {
    if (!chatEnabled || openingUserIdRef.current === userId) return;
    openingUserIdRef.current = userId;
    try {
      const created = await api<ConversationListItem>(`/chat/conversations/direct/${userId}`, {
        method: 'POST',
      });
      let ready = created;
      if (created.hidden) {
        await api(`/chat/conversations/${created.id}`, {
          method: 'PATCH',
          body: { hidden: false },
        });
        ready = { ...created, hidden: false };
        void invalidateConversationLists(queryClient);
      }
      warmDirectConversationCache(queryClient, ready);
      if (openingUserIdRef.current !== userId) return;
      showChat(ready.id, sourceRect);
    } catch (error) {
      if (openingUserIdRef.current === userId) toastApiError(error);
    } finally {
      if (openingUserIdRef.current === userId) openingUserIdRef.current = null;
    }
  }

  /** Обработчик клика по строке экспресс-панели. */
  function handleSelect(entry: RightRailEntry, sourceRect: SourceRect) {
    if (entry.kind === 'conversation') {
      openingUserIdRef.current = null;
      showChat(entry.conversation.id, sourceRect);
      return;
    }
    void openDirectUserChat(entry.user.id, sourceRect);
  }

  // Экспресс-лента: беседы (кроме задач и писем) + активные коллеги online/away без истории переписки.
  const entries = useMemo(() => {
    if (!chatEnabled) return [];
    return buildRightRailEntries(
      data?.items ?? [],
      activeUsersData?.items ?? [],
      me?.id,
      presenceStatuses,
    );
  }, [chatEnabled, data?.items, activeUsersData?.items, me?.id, presenceStatuses]);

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
        {entries.map((entry) => {
          const isDirectOrUser = entry.kind === 'user' || entry.peerId !== null;
          const presenceStatus = isDirectOrUser
            ? entryPresenceStatus(entry, presenceStatuses)
            : null;
          return (
            <ChatRailRow
              key={entry.kind === 'conversation' ? entry.conversation.id : `user:${entry.user.id}`}
              entry={entry}
              meId={me?.id}
              presenceStatus={presenceStatus}
              onSelect={handleSelect}
            />
          );
        })}
      </div>
    </aside>
  );
}
