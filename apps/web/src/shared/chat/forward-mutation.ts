import type { ChatMessage, ForwardMessagesBody, Paginated } from '@nodus/contracts';
import { ErrorCode, errorMessages, ui } from '@nodus/contracts';
import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { api, ApiError } from '../api-client.js';
import { useAuthStore } from '../auth-store.js';
import { currentSessionEpoch } from '../lib/session-epoch.js';
import { chatKeys } from './chat-keys.js';
import { cachedConversation } from './chat-queries.js';
import { invalidateChatConversationMutation } from './conversation-list-invalidation.js';
import { useScrollEndStore } from './scroll-end-store.js';
import { patchConversationLastMessage } from './ws-apply-conversations.js';
import { applyBufferedReadsToMessage } from './ws-apply-read-by.js';

/** Итог синхронного применения пересланной пачки в кэши ленты и треда. */
export interface ForwardApplyResult {
  needListRefetch: boolean;
  needThreadRefetch: boolean;
}

/** Переменные мутации пересылки сообщений. */
export interface ForwardMessagesVars {
  targetId: string;
  body: ForwardMessagesBody;
  /** Точный scope ленты-приёмника (`conversation:` / `feed:` / `thread:`), если известен инициатору. */
  scrollScope?: string;
}

/** Определяет scope докрутки ленты-приёмника, включая каналы (`feed:<id>`). */
export function resolveForwardScrollScope(
  qc: QueryClient,
  targetId: string,
  threadRootId: string | null,
  explicitScope?: string,
): string {
  if (explicitScope) return explicitScope;
  if (threadRootId) return `thread:${threadRootId}`;
  return cachedConversation(qc, targetId)?.type === 'project_channel'
    ? `feed:${targetId}`
    : `conversation:${targetId}`;
}

/**
 * Дописывает подтверждённые сервером сообщения в кэш страницы без дыр по `seq`
 * и без дублей по `id`. Вставляет перед хвостом оптимистичных темпов (`seq === 0`).
 * Возвращает `null`, если кэш отсутствует или между хвостом и пачкой есть дыра.
 */
function mergeConfirmedBatch(
  old: Paginated<ChatMessage> | undefined,
  batch: readonly ChatMessage[],
  threadRootId: string | null,
): { next: Paginated<ChatMessage>; addedCount: number } | null {
  if (!old) return null;
  const knownIds = new Set(old.items.map((m) => m.id));
  let lastSeq = 0;
  for (let i = old.items.length - 1; i >= 0; i -= 1) {
    if (old.items[i]!.seq > 0) {
      lastSeq = old.items[i]!.seq;
      break;
    }
  }
  const toInsert: ChatMessage[] = [];
  for (const message of batch) {
    if (knownIds.has(message.id)) continue;
    // Для окна треда `seq` сквозной по всей беседе: пропускать чужие сообщения
    // нельзя, иначе окно потеряет промежуточные ответы — просим честный рефеч.
    if (lastSeq === 0 ? message.seq !== 1 : lastSeq + 1 !== message.seq) {
      return null;
    }
    knownIds.add(message.id);
    lastSeq = message.seq;
    toInsert.push(message);
  }
  if (toInsert.length === 0) return { next: old, addedCount: 0 };
  const items = [...old.items];
  const tempAt = items.findIndex((m) => m.seq === 0);
  items.splice(tempAt === -1 ? items.length : tempAt, 0, ...toInsert);
  if (threadRootId) {
    const rootIndex = items.findIndex((m) => m.id === threadRootId);
    if (rootIndex !== -1) {
      const root = items[rootIndex]!;
      items[rootIndex] = { ...root, threadRepliesCount: root.threadRepliesCount + toInsert.length };
    }
  }
  return { next: { ...old, items }, addedCount: toInsert.length };
}

/**
 * Синхронно применяет ответ пересылки (`ChatMessage[]`) в кэши ленты и открытого
 * треда, чтобы `ScrollEndResponder` считал прокрутку уже по новым сообщениям, а не
 * по старому `scrollHeight` до завершения `invalidateQueries`. Возвращает флаги
 * необходимости точечного рефеча основной ленты и/или открытого треда.
 */
export function applyForwardedMessages(
  qc: QueryClient,
  targetId: string,
  threadRootId: string | null,
  created: readonly ChatMessage[],
): ForwardApplyResult {
  if (created.length === 0) {
    return { needListRefetch: true, needThreadRefetch: threadRootId !== null };
  }
  const meId = useAuthStore.getState().user?.id ?? null;
  const isDirect = cachedConversation(qc, targetId)?.type === 'direct';
  const sorted = [...created]
    .sort((a, b) => a.seq - b.seq)
    .map((message) => applyBufferedReadsToMessage(qc, targetId, message, meId, isDirect));

  const listKey = chatKeys.messages(targetId);
  const listOld = qc.getQueryData<Paginated<ChatMessage>>(listKey);
  const listMerged = mergeConfirmedBatch(listOld, sorted, threadRootId);
  if (listMerged && listMerged.addedCount > 0) {
    qc.setQueryData<Paginated<ChatMessage>>(listKey, listMerged.next);
  }

  // Сразу обновляем превью и активность беседы в списках для корней и своих
  // пересылок в треды каналов (#1403, #1955).
  const newest = sorted[sorted.length - 1];
  if (newest) {
    patchConversationLastMessage(qc, targetId, newest, meId);
  }

  if (threadRootId === null) {
    return { needListRefetch: listMerged === null, needThreadRefetch: false };
  }

  const threadKey = chatKeys.thread(targetId, threadRootId);
  const threadOld = qc.getQueryData<Paginated<ChatMessage>>(threadKey);
  const needListRefetch = listOld !== undefined && listMerged === null;
  if (!threadOld) {
    return { needListRefetch, needThreadRefetch: false };
  }
  const threadMerged = mergeConfirmedBatch(threadOld, sorted, null);
  if (threadMerged && threadMerged.addedCount > 0) {
    qc.setQueryData<Paginated<ChatMessage>>(threadKey, threadMerged.next);
  }
  return { needListRefetch, needThreadRefetch: threadMerged === null };
}

/**
 * Пересылка сообщений (линия A #87): после ответа сервера синхронно кладёт
 * созданные копии в кэш (при дыре по `seq` точечно перезапрашивает только
 * отставшую ленту/тред без блокировки `onSuccess` композера) и ровно один раз
 * запрашивает докрутку ленты-приёмника в самый низ.
 */
export function useForwardMessages() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: ForwardMessagesVars) =>
      api<ChatMessage[]>(`/chat/conversations/${vars.targetId}/forward`, {
        method: 'POST',
        body: vars.body,
      }),

    onSuccess: (created, vars) => {
      const threadRootId = vars.body.threadRootId ?? null;
      const scope = resolveForwardScrollScope(qc, vars.targetId, threadRootId, vars.scrollScope);
      const status = applyForwardedMessages(qc, vars.targetId, threadRootId, created);
      // `invalidateChatConversationMutation` уже инвалидирует `channelThreads` через `invalidateNow` (#1051, #1955).
      invalidateChatConversationMutation(qc, vars.targetId);

      const refetchTasks: Promise<void>[] = [];
      if (status.needListRefetch) {
        refetchTasks.push(
          qc.invalidateQueries({ queryKey: chatKeys.messages(vars.targetId), exact: true }),
        );
      }
      if (status.needThreadRefetch && threadRootId) {
        refetchTasks.push(
          qc.invalidateQueries({ queryKey: chatKeys.thread(vars.targetId, threadRootId) }),
        );
      }
      if (refetchTasks.length === 0) {
        useScrollEndStore.getState().request(scope, 'smooth');
      } else {
        // Не делаем onSuccess async, чтобы ForwardBanner и тост успеха не висели
        // на медленном GET /messages; докрутку ждём только для нужного ключа с проверкой сессии.
        const epoch = currentSessionEpoch();
        void Promise.all(refetchTasks).then(
          () => {
            if (currentSessionEpoch() === epoch) {
              useScrollEndStore.getState().request(scope, 'smooth');
            }
          },
          () => undefined,
        );
      }
      // Тостов здесь нет: пересылка одиночная (вердикт 24.09); тост успеха —
      // в композере-инициаторе (use-composer-submit).
    },

    onError: (error) => {
      // Доменные запреты пересылки (вынос из секретного проекта, опрос, уволенный собеседник)
      // показываем русской причиной из словаря контрактов (I15, #2006); при сетевой/500 — общий тост.
      const mapped =
        error instanceof ApiError && error.code !== ErrorCode.INTERNAL_ERROR
          ? errorMessages[error.code as ErrorCode]
          : undefined;
      toast.error(mapped ?? ui.common.sendError);
    },
  });
}
