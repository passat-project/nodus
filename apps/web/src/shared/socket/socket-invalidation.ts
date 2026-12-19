import type { QueryClient } from '@tanstack/react-query';
import {
  CHAT_EVENTS,
  chatVoiceTranscribedPayloadSchema,
  isQuietUnreadSystemBlock,
  type RealtimeEnvelope,
} from '@nodus/contracts';

import { lettersKeys } from '../api/letters-keys.js';
import { wasInvalidatedRecently } from '../api/task-invalidate.js';
import { chatKeys } from '../chat/chat-keys.js';
import { conversationRowKeys, inListCaches } from '../chat/conversation-rows.js';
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
import {
  applyVoiceListenedEvent,
  applyVoiceTranscribedEvent,
} from '../chat/voice/ws-apply-voice.js';
import { bumpCommentsOnce, useCommentsLive } from '../tasks/comments-live.js';
import { createEchoBatcher, isOwnEvent, type EchoAwareBatcher } from './echo-batcher.js';
import {
  dispatchDomainInvalidation,
  handleAboutMeMembership,
  handleConversationDeleted,
} from './socket-domain-invalidation.js';
import {
  dispatchChatMetaInvalidation,
  pushProjectMessageSent,
  pushVaultInvalidation,
} from './socket-invalidation-chat-meta.js';
import {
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

export function createRealtimeInvalidator(queryClient: QueryClient): RealtimeInvalidator {
  const echo = createEchoBatcher(
    (key, mark) => {
      // Своё эхо (#1051): мутация уже перезапросила ключ по ответу — второй
      // раунд той же волны не нужен. Гасится ТОЛЬКО эхо текущего пользователя:
      // правка коллеги по тому же ключу в эти же 2 секунды проходит. Событие без
      // автора (старый gateway, системный таймер) не гасим.
      if (mark?.ownOnly && wasInvalidatedRecently(key)) return;
      // Куст бесед — точечно списками (`invalidateConversationLists`), без
      // префикса `conversations()`: одиночные строки соседей не трогаются.
      if (isConversationListsKey(key)) {
        invalidateConversationLists(queryClient);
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

  /** Сообщение беседы задачи → живой счётчик комментариев (#252): задача
   *  беседы — из кэшей списка (строка беседы несёт ссылку на задачу). */
  function bumpTaskComments(payload: Record<string, unknown>, kind: string, by: number): void {
    const conversationId = typeof payload.conversationId === 'string' ? payload.conversationId : '';
    const messageId = typeof payload.messageId === 'string' ? payload.messageId : '';
    const taskId = conversationId ? cachedConversation(queryClient, conversationId)?.task?.id : '';
    if (taskId && messageId) bumpCommentsOnce(taskId, `${kind}:${messageId}`, by);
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
      const batcher = echo.forEvent(fromAutomation ? null : (envelope.actorId ?? null));

      switch (envelope.type) {
        case 'chat.message_sent': {
          // Локальное применение по seq; дыра/нет DTO — коалесцированный рефеч.
          const applied = applySentMessage(queryClient, payload as never);
          if (!applied) push(batcher, conversationId, 'messages');
          const msgDto = payload.message as
            | {
                kind?: string;
                block?: { kind?: string; event?: string } | null;
                text?: string;
                attachments?: unknown[];
                replyToId?: string | null;
                reply?: { author?: unknown } | null;
              }
            | undefined;
          const isSystemKind = msgDto?.kind === 'system';
          const isQuietSystemWelcome = isSystemKind && isQuietUnreadSystemBlock(msgDto?.block);
          const isRegularMessage =
            !msgDto?.kind || msgDto.kind === 'text' || msgDto.kind === 'poll';
          if (isRegularMessage) bumpTaskComments(payload, 'sent', 1);
          // Системные логи (`kind='system'`) не влияют на витрину/бейджи; исключение — тихое
          // приветствие `company_member_joined` (#1590), обновляющее `unread_quiet` в `unreadSummary`.
          if (isSystemKind) {
            if (isQuietSystemWelcome && !isOwnEvent(envelope.actorId ?? null) && conversationId) {
              const cached = cachedConversation(queryClient, conversationId);
              if (cached !== undefined && !cached.snoozed) {
                batcher.push(chatKeys.unreadSummary(), 'list');
              } else if (cached === undefined) {
                batcher.push(chatKeys.conversations(), 'list');
              }
            }
            return;
          }
          // Точка «есть новые»/счётчик трэда и превью списка — по окнам. Строку
          // беседы в карточке перечитывает чужое сообщение (моё непрочитанным
          // не считается).
          push(batcher, conversationId, 'states');
          const own = isOwnEvent(envelope.actorId ?? null);
          if (!own) pushRows(batcher, conversationId);
          // Витрина #211 (PERF-14): одиночную витрину обновляем точечно; проектную — только при наличии вложений/ссылок.
          const mayTouchVault =
            !msgDto ||
            (Array.isArray(msgDto.attachments) && msgDto.attachments.length > 0) ||
            (typeof msgDto.text === 'string' && /https?:\/\//i.test(msgDto.text));
          pushVault(batcher, conversationId, mayTouchVault);
          // #1431: если корневое сообщение с DTO однозначно классифицировано и пропатчило
          // известную беседу в кэше, не устраиваем шторм GET /chat/conversations на 170 человек —
          // для чужих обновляем только лёгкую сводку непрочитанных; для отложенной (`snoozed`),
          // новой беседы, без DTO или при цитате без автора — рефетч списка (#1511).
          const isRootWithDto =
            Boolean(msgDto) &&
            !(msgDto?.replyToId && !msgDto.reply?.author) &&
            (payload.threadRootId === null || payload.threadRootId === undefined);
          const cached = conversationId
            ? cachedConversation(queryClient, conversationId)
            : undefined;
          if (conversationId) {
            const listed = cached !== undefined && inListCaches(queryClient, conversationId);
            if (isRootWithDto && listed && !(!own && cached.snoozed)) {
              if (!own) batcher.push(chatKeys.unreadSummary(), 'list');
            } else {
              batcher.push(chatKeys.conversations(), 'list');
            }
            pushProjectMessageSent(batcher, queryClient, conversationId, cached);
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
        case CHAT_EVENTS.VOICE_TRANSCRIBED: {
          // Расшифровка голосового дозрела или перезапущена (#1241): патчим
          // вложение в кэше ленты и тредов на месте без рефетча.
          const parsed = chatVoiceTranscribedPayloadSchema.safeParse(payload);
          if (parsed.success) {
            applyVoiceTranscribedEvent(queryClient, {
              conversationId: parsed.data.conversationId,
              messageId: parsed.data.messageId,
              attachmentId: parsed.data.attachmentId,
              transcriptStatus: parsed.data.transcriptStatus,
              transcriptText: parsed.data.transcriptText,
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
          // Локальный патч реакций (ws-apply, #124): чипы обновляются без
          // рефеча; нет сообщения в кэше — коалесцированный рефеч ленты.
          const applied = applyReactionEvent(
            queryClient,
            payload as never,
            envelope.type === 'chat.reaction_added',
          );
          if (!applied) push(batcher, conversationId, 'messages');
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
          // #186, #1585: название/аватар/статус/перенос — у всех участников и в затронутых пространствах проектов.
          pushConversationLifecycle(batcher, queryClient, conversationId, false, payload);
          return;
        case CHAT_EVENTS.CONVERSATION_DELETED:
          // #1688: беседа удалена администратором — чистим кэши, списки, сводку и избранное.
          handleConversationDeleted(queryClient, batcher, conversationId);
          return;
        case 'chat.member_added':
          pushConversationLifecycle(batcher, queryClient, conversationId, true, payload);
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
