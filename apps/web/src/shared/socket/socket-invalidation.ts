/* eslint-disable nodus-internal/max-lines-warn -- центральный диспетчер WS-инвалидации чата, задач и писем с эхо-фильтром (#124, #2028) */
import type { QueryClient } from '@tanstack/react-query';
import { isQuietUnreadSystemBlock, type RealtimeEnvelope } from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { lettersKeys } from '../api/letters-keys.js';
import { wasInvalidatedRecently } from '../api/task-invalidate.js';
import { chatKeys } from '../chat/chat-keys.js';
import { patchConversationUnreadAnchorsCount } from '../chat/unread-anchors-api.js';
import { conversationRowKeys } from '../chat/conversation-rows.js';
import { cachedConversation } from '../chat/chat-queries.js';
import { pruneRemovedReader } from '../chat/ws-apply-conversations.js';
import {
  invalidateConversationLists,
  isConversationListsKey,
} from '../chat/conversation-list-invalidation.js';
import {
  applyAttachmentPreviewEvent,
  applyLinkPreviewEvent,
  applyReactionEvent,
  applySentMessage,
} from '../chat/ws-apply.js';
import { createReadReceiptCoalescer } from '../chat/read-receipt-coalescer.js';
import { dispatchMessageReadInvalidation } from './socket-invalidation-read.js';
import { applyVoiceListenedEvent } from '../chat/voice/ws-apply-voice.js';
import { bumpCommentsOnce, useCommentsLive } from '../tasks/comments-live.js';
import { patchTaskUnreadInCache, pushTaskUnreadInvalidations } from '../tasks/task-unread-cache.js';
import { createEchoBatcher, isOwnEvent, type EchoAwareBatcher } from './echo-batcher.js';
import {
  dispatchDomainInvalidation,
  handleAboutMeMembership,
} from './socket-domain-invalidation.js';
import { flushViewsWorkspaceEntityKey } from './views-invalidation.js';
import {
  dispatchChatMetaInvalidation,
  pushVaultInvalidation,
} from './socket-invalidation-chat-meta.js';
import {
  dispatchSentConversationInvalidation,
  pushConversationCreated,
  pushConversationLifecycle,
  pushMessageBodyInvalidation,
  pushPollOrThreadInvalidation,
} from './socket-invalidation-chat-space.js';

/**
 * Роутер WS-событий → инвалидации (#104: сервер — единственная истина).
 * Раунд 3 («буря рефечей»): (1) message_sent с полным DTO применяется в кэш
 * ЛОКАЛЬНО по seq (ws-apply) — рефеча ленты нет вовсе; (2) остальные события
 * коалесцируются батчером (invalidation-batcher): каждый ключ инвалидируется
 * один раз за окно, список бесед — по медленному ярусу (гистерезис
 * пересортировки). Префикс messages(id) покрывает и трэд-ключи.
 * notification.* (#100): журнал/сводка — быстрый ярус; тосты — через мост
 * notification-bridge (фича регистрирует синк, shared не знает features).
 * Письма (#463): событие несёт только `letterId` — карточка перечитывается,
 * списки помечаются устаревшими без перезапроса (`letter-invalidation.ts`).
 *
 * Одна правка — один раунд (#1051): эхо собственной мутации не повторяет
 * перезапрос ключей, уже обновлённых по ответу (батчер помнит автора события,
 * `echo-batcher.ts`). Эхо, обгонившее ответ мутации, пройдёт обычным раундом:
 * ответ обычно приходит раньше конвейера событий (опрос outbox — до 50 мс),
 * но гарантией это не является — пропущенное изменение дороже лишнего запроса.
 *
 * Куст бесед — точечно: списки обновляются событием любой беседы, одиночные
 * строки (беседа задачи/письма/проекта в карточке, личка) — только событием
 * своей. Прежде каждое чужое сообщение перечитывало весь куст.
 */
export interface RealtimeInvalidator {
  handle: (envelope: RealtimeEnvelope) => void;
  flush: () => void;
  dispose: () => void;
}

/** Проверяет, является ли ключ запросом карточки задачи (`['tasks', 'detail', taskId]`). */
function isTaskDetailKey(key: readonly unknown[]): boolean {
  return key[0] === 'tasks' && key[1] === 'detail' && typeof key[2] === 'string';
}

export function createRealtimeInvalidator(queryClient: QueryClient): RealtimeInvalidator {
  const echo = createEchoBatcher(
    (key, mark) => {
      // Своё эхо (#1051, #1967): мутация текущей вкладки уже перезапросила ключ
      // по ответу — второй раунд той же волны не нужен. Гасится ТОЛЬКО эхо
      // текущей вкладки: правка коллеги И одновременная правка в другой вкладке
      // того же пользователя проходят всегда.
      if (mark?.ownOnly && wasInvalidatedRecently(key)) return;
      // Куст бесед — точечно списками (`invalidateConversationLists`), без
      // префикса `conversations()`: одиночные строки соседей не трогаются.
      if (isConversationListsKey(key)) {
        invalidateConversationLists(queryClient);
        return;
      }
      if (flushViewsWorkspaceEntityKey(queryClient, key)) return;
      // Гонка одновременных правок (< 500 мс, #1967): если в момент прихода
      // внешнего события по карточке задачи уже летит старый refetch собственной
      // мутации, отменяем его перед повторной инвалидацией, чтобы старый ответ
      // не перетёр более новое серверное состояние.
      if (
        !mark?.ownOnly &&
        isTaskDetailKey(key) &&
        (queryClient.isFetching?.({ queryKey: key }) ?? 0) > 0 &&
        typeof queryClient.cancelQueries === 'function'
      ) {
        void queryClient
          .cancelQueries({ queryKey: key })
          .then(() => queryClient.invalidateQueries({ queryKey: key }));
        return;
      }
      void queryClient.invalidateQueries({ queryKey: key });
    },
    // Джиттер поверх окна (#1431): размазывает синхронный залп 170 клиентов на broadcast/list.
    { jitterMs: { feed: 150, list: 800 } },
  );
  // Коалесирование входящих чужих `chat.message_read` (~180 мс): один патч на пачку (#1569).
  const readCoalescer = createReadReceiptCoalescer(queryClient);

  function push(
    batcher: EchoAwareBatcher,
    cid: string | null,
    key: 'messages' | 'states' | 'pins',
  ): void {
    if (!cid) return;
    const qk =
      key === 'messages'
        ? chatKeys.messages(cid)
        : key === 'states'
          ? chatKeys.threadStates(cid)
          : chatKeys.pins(cid);
    batcher.push(qk, 'feed');
  }

  /** Точечная инвалидация витрины беседы и (опционально) агрегированной витрины проекта. */
  const pushVault = (b: EchoAwareBatcher, cid: string | null, proj = true, fb = false) =>
    pushVaultInvalidation(b, queryClient, cid, proj, fb);

  /** Одиночные строки этой беседы в кэше (карточки/личка) — живые счётчики. */
  function pushRows(
    batcher: EchoAwareBatcher,
    conversationId: string | null,
    tier: 'feed' | 'list' = 'list',
  ): void {
    if (!conversationId) return;
    for (const key of conversationRowKeys(queryClient, conversationId)) batcher.push(key, tier);
  }

  /** Событие адресовано МНЕ (исключили, сменили мою роль). */
  const aboutMe = (
    batcher: EchoAwareBatcher,
    payload: Record<string, unknown>,
    conversationId: string | null,
    removed: boolean,
  ) => handleAboutMeMembership(queryClient, batcher, payload, conversationId, removed);

  /** Сообщение беседы задачи → живой счётчик комментариев (#252) и непрочитанных (#2028):
   *  `taskId` берём из payload события или из кэша списка бесед. */
  function resolveEventTaskId(payload: Record<string, unknown>): string {
    if (typeof payload.taskId === 'string' && payload.taskId.length > 0) return payload.taskId;
    const conversationId = typeof payload.conversationId === 'string' ? payload.conversationId : '';
    return conversationId ? (cachedConversation(queryClient, conversationId)?.task?.id ?? '') : '';
  }

  function bumpTaskComments(payload: Record<string, unknown>, kind: string, by: number): string {
    const messageId = typeof payload.messageId === 'string' ? payload.messageId : '';
    const taskId = resolveEventTaskId(payload);
    if (taskId && messageId) bumpCommentsOnce(taskId, `${kind}:${messageId}`, by);
    return taskId;
  }

  return {
    handle(envelope: RealtimeEnvelope): void {
      const payload = (envelope.payload ?? {}) as Record<string, unknown>;
      const conversationId =
        typeof payload.conversationId === 'string' ? payload.conversationId : null;
      // Асинхронные правила автоматизации и шаги кнопок (#1452) приходят ПОСЛЕ
      // HTTP-ответа инициатора (часто с actorId владельца правила === инициатор):
      // не гасим их как синхронное эхо собственной мутации.
      const fromAutomation =
        payload.automation === true ||
        (payload.via !== undefined && payload.via !== null && typeof payload.via === 'object');
      const batcher = echo.forEvent(
        fromAutomation ? null : (envelope.actorId ?? null),
        fromAutomation ? null : (envelope.originTabId ?? null),
      );

      switch (envelope.type) {
        case 'chat.message_sent': {
          const msgDto = payload.message as
            | {
                kind?: string;
                urgent?: boolean;
                block?: { kind?: string; event?: string } | null;
                text?: string;
                attachments?: unknown[];
                replyToId?: string | null;
                reply?: { author?: { id?: string } | null } | null;
                mentionedUserIds?: readonly string[] | null;
                forwardedFrom?: unknown;
              }
            | undefined;
          // Локальное применение по seq; дыра/нет DTO — коалесцированный рефеч.
          // Для пересланного сообщения всегда догружаем ленту по REST: toFreshDto
          // скрывает указатели источника (null), чтобы не утечь не-участникам через WS,
          // а персонализированный доступ возвращает toDtos (#1560).
          const applied = applySentMessage(queryClient, payload as never);
          const isForwarded = payload.forwarded === true || msgDto?.forwardedFrom != null;
          if (!applied || isForwarded) push(batcher, conversationId, 'messages');
          const isSystemKind = msgDto?.kind === 'system';
          const isQuietSystemWelcome = isSystemKind && isQuietUnreadSystemBlock(msgDto?.block);
          const isRegularMessage =
            !msgDto?.kind || msgDto.kind === 'text' || msgDto.kind === 'poll';
          const eventTaskId = isRegularMessage ? bumpTaskComments(payload, 'sent', 1) : '';
          // Системные логи (`kind='system'`) не влияют на витрину/бейджи; исключение — тихое
          // приветствие `company_member_joined` (#1590), обновляющее `unread_quiet` в `unreadSummary`.
          if (isSystemKind) {
            if (isQuietSystemWelcome && !isOwnEvent(envelope.actorId ?? null) && conversationId) {
              const cached = cachedConversation(queryClient, conversationId);
              if (cached !== undefined) {
                batcher.push(chatKeys.unreadSummary(), 'list');
              } else {
                batcher.push(chatKeys.conversations(), 'list');
              }
            }
            return;
          }
          // Точка «есть новые»/счётчик трэда и превью списка — по окнам. Строку
          // беседы в карточке перечитывает чужое сообщение (моё непрочитанным
          // не считается).
          push(batcher, conversationId, 'states');
          if (
            conversationId &&
            payload.threadRootId !== null &&
            payload.threadRootId !== undefined
          ) {
            batcher.push(chatKeys.channelThreads(conversationId), 'list');
          }
          const own = isOwnEvent(envelope.actorId ?? null);
          if (!own) pushRows(batcher, conversationId);
          // Входящее `@упоминание`/`@all` или прямой `reply` обновляет очередь якорей кнопки `@` (#1845).
          if (!own && conversationId && msgDto) {
            const meId = useAuthStore.getState().user?.id ?? null;
            const mentions = Array.isArray(msgDto.mentionedUserIds) ? msgDto.mentionedUserIds : [];
            const convType = cachedConversation(queryClient, conversationId)?.type;
            const isMentionOrReply =
              meId !== null &&
              (mentions.includes(meId) ||
                mentions.includes('all') ||
                (convType !== 'direct' &&
                  msgDto.replyToId != null &&
                  msgDto.reply?.author?.id === meId));
            if (isMentionOrReply) {
              batcher.push(chatKeys.unreadAnchors(conversationId), 'feed');
            }
          }
          // Живой счётчик непрочитанных задачи и очередь «Требует внимания» (#2028, #2068):
          // обновляем и общее число, и бакет важности (`urgent`/`important`/`normal`) без F5.
          if (!own && isRegularMessage && eventTaskId) {
            const messageId = typeof payload.messageId === 'string' ? payload.messageId : '';
            const meId = useAuthStore.getState().user?.id ?? '';
            const mentions = msgDto?.mentionedUserIds ?? [];
            const bump: 'urgent' | 'important' | 'normal' = msgDto?.urgent
              ? 'urgent'
              : mentions.includes(meId) ||
                  mentions.includes('all') ||
                  (msgDto?.replyToId != null && msgDto?.reply?.author?.id === meId)
                ? 'important'
                : 'normal';
            patchTaskUnreadInCache(
              queryClient,
              eventTaskId,
              (prev) => prev + 1,
              messageId ? `sent:${messageId}` : undefined,
              { bump },
            );
            pushTaskUnreadInvalidations(queryClient, batcher);
          }
          // Витрина #211 (PERF-14): одиночную витрину обновляем точечно; проектную — только при наличии вложений/ссылок.
          const mayTouchVault =
            !msgDto ||
            (Array.isArray(msgDto.attachments) && msgDto.attachments.length > 0) ||
            (typeof msgDto.text === 'string' && /https?:\/\//i.test(msgDto.text));
          pushVault(batcher, conversationId, mayTouchVault);
          if (conversationId) {
            dispatchSentConversationInvalidation({
              batcher,
              queryClient,
              conversationId,
              own,
              threadRootId: typeof payload.threadRootId === 'string' ? payload.threadRootId : null,
              msgDto,
            });
          }
          // Индикатор «Новое в чате» в журнале писем (#465): при чужом сообщении
          // в беседе письма обновляем активный список (счётчик раздела не меняется).
          if (
            conversationId &&
            !own &&
            cachedConversation(queryClient, conversationId)?.letter?.id
          ) {
            batcher.push(lettersKeys.lists(), 'list');
          }
          return;
        }
        case 'chat.link_preview_ready': {
          // Превью дозрело (#212): патч сообщения на месте (скелетон →
          // карточка без рефетча); витрина «Ссылки» — по окну.
          applyLinkPreviewEvent(queryClient, payload as never);
          pushVault(batcher, conversationId);
          return;
        }
        case 'chat.attachment_preview_ready': {
          // Фоновая миниатюра готова (#221): патч вложения на месте
          // (заглушка → превью без рефетча); витрина «Картинки» — по окну.
          applyAttachmentPreviewEvent(queryClient, payload as never);
          pushVault(batcher, conversationId);
          return;
        }
        case 'chat.voice_listened': {
          // Личная отметка прослушивания голосового (#1172): гасим точку в
          // других вкладках/устройствах без рефетча.
          if (conversationId && typeof payload.messageId === 'string') {
            applyVoiceListenedEvent(queryClient, {
              conversationId,
              messageId: payload.messageId,
            });
          }
          return;
        }
        case 'chat.message_edited':
        case 'chat.message_deleted': {
          // Тихое дописывание файла в системную строку пачки (#495):
          // обновляем только ленту этой беседы без рефетча списка бесед, витрины и избранного.
          if (envelope.type === 'chat.message_edited' && payload.silent === true) {
            push(batcher, conversationId, 'messages');
            return;
          }
          pushMessageBodyInvalidation(
            batcher,
            queryClient,
            conversationId,
            payload,
            envelope.type === 'chat.message_deleted',
          );
          return;
        }
        case 'task.comments_counted': {
          // Точное значение после серверного пересчёта (#252) — без рефеча досок.
          if (typeof payload.taskId === 'string' && typeof payload.commentsCount === 'number') {
            useCommentsLive.getState().setExact(payload.taskId, payload.commentsCount);
          }
          return;
        }
        case 'chat.message_read':
          dispatchMessageReadInvalidation({
            queryClient,
            batcher,
            readCoalescer,
            conversationId,
            payload,
            push,
          });
          return;
        case 'chat.reaction_added':
        case 'chat.reaction_removed': {
          if (!conversationId) return;
          // Локальный патч реакций (ws-apply, #124): чипы обновляются без
          // рефеча; нет сообщения в кэше — коалесцированный рефеч ленты.
          const applied = applyReactionEvent(
            queryClient,
            payload as never,
            envelope.type === 'chat.reaction_added',
          );
          if (!applied) push(batcher, conversationId, 'messages');
          // Обновление сердечка и кнопки `♥` автора исходного сообщения без F5 (#1845).
          const meId = useAuthStore.getState().user?.id;
          const reactionPayload = payload as {
            messageAuthorId?: string;
            userId?: string;
            threadRootId?: string | null;
            unreadReactionsCount?: number;
          };
          if (meId && reactionPayload.messageAuthorId === meId && reactionPayload.userId !== meId) {
            if (typeof reactionPayload.unreadReactionsCount === 'number') {
              patchConversationUnreadAnchorsCount(queryClient, conversationId, {
                unreadReactionsCount: reactionPayload.unreadReactionsCount,
              });
            }
            batcher.push(chatKeys.unreadAnchors(conversationId), 'feed');
            if (reactionPayload.threadRootId != null) {
              batcher.push(chatKeys.threadStates(conversationId), 'feed');
            }
          }
          return;
        }
        case 'chat.reactions_read': {
          if (!conversationId) return;
          const readPayload = payload as {
            unreadReactionsCount?: number;
            threadRootId?: string | null;
            all?: boolean;
          };
          if (typeof readPayload.unreadReactionsCount === 'number') {
            patchConversationUnreadAnchorsCount(queryClient, conversationId, {
              unreadReactionsCount: readPayload.unreadReactionsCount,
            });
          }
          batcher.push(chatKeys.unreadAnchors(conversationId), 'feed');
          if (readPayload.threadRootId != null || readPayload.all === true) {
            batcher.push(chatKeys.threadStates(conversationId), 'feed');
          }
          return;
        }
        case 'chat.mentions_read': {
          if (!conversationId) return;
          const readPayload = payload as { unreadMentionsCount?: number };
          if (typeof readPayload.unreadMentionsCount === 'number') {
            patchConversationUnreadAnchorsCount(queryClient, conversationId, {
              unreadMentionsCount: readPayload.unreadMentionsCount,
            });
          }
          batcher.push(chatKeys.unreadAnchors(conversationId), 'feed');
          return;
        }
        case 'chat.poll_vote':
        case 'chat.poll_closed':
        case 'chat.poll_edited':
        case 'chat.thread_created':
          pushPollOrThreadInvalidation(batcher, queryClient, envelope.type, conversationId);
          return;
        case 'chat.message_pinned':
        case 'chat.message_unpinned':
          push(batcher, conversationId, 'messages');
          push(batcher, conversationId, 'pins');
          return;
        case 'chat.conversation_created':
          pushConversationCreated(batcher, queryClient, payload);
          return;
        case 'chat.conversation_updated':
          pushConversationLifecycle(batcher, queryClient, conversationId, false, payload);
          return;
        case 'chat.member_added':
          pushConversationLifecycle(batcher, queryClient, conversationId, true, payload, true);
          return;
        case 'chat.member_removed':
        case 'chat.member_role_changed': {
          const removed = envelope.type === 'chat.member_removed';
          if (aboutMe(batcher, payload, conversationId, removed)) return;
          // При исключении другого участника чистим отложенный буфер квитанций
          // и локально убираем его из `readBy` (#1051, #1516, #1569).
          if (removed && conversationId && typeof payload.userId === 'string') {
            readCoalescer.pruneUser(conversationId, payload.userId);
            pruneRemovedReader(queryClient, conversationId, payload.userId);
          }
          pushConversationLifecycle(batcher, queryClient, conversationId, true, payload);
          return;
        }
        case 'chat.attachment_updated': {
          // Новая версия файла из сохранения ONLYOFFICE (#182): лента и файловые ключи перечитываются без F5.
          push(batcher, conversationId, 'messages');
          if (typeof payload.fileId === 'string') batcher.push(['files', payload.fileId], 'feed');
          return;
        }
        default:
          if (dispatchChatMetaInvalidation(batcher, queryClient, envelope.type, payload)) return;
          // Доменные события задач, писем, каталогов, реестров и процессов (I5).
          dispatchDomainInvalidation(batcher, queryClient, envelope, payload);
          return;
      }
    },

    flush() {
      readCoalescer.flush();
      echo.flush();
    },
    dispose() {
      readCoalescer.dispose();
      echo.dispose();
    },
  };
}
