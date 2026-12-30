import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ErrorCode,
  type AssistantMessageList,
  type AssistantSession,
  type AssistantSessionList,
  type SendAssistantMessageResponse,
} from '@nodus/contracts';

import { ApiError, api } from '../../../shared/api-client.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { assistantKeys, useAssistantMessages, useAssistantSessions } from './assistant-queries.js';
import { queryClient } from '../../../shared/lib/query-client.js';
import { currentSessionEpoch } from '../../../shared/lib/session-epoch.js';
import { registerSessionReset } from '../../../shared/session-reset.js';
import { useAssistantStore } from '../model/assistant-store.js';
import { mergeLiveMessage } from '../model/assistant-merge.js';
import type { StreamEvent } from '../model/assistant-stream.js';
import {
  isRunStreamActive,
  setRunStreamEndHook,
  startRunStream,
  stopRunStream,
} from './assistant-run-stream.js';

/**
 * Остановка SSE-потока и отложенной подписки при выходе или смене пользователя:
 * сам стор `useAssistantStore` сбрасывается в своём модуле до загрузки чанка API.
 */
registerSessionReset(() => {
  stopRunStream();
  clearPendingAttach();
});

export function useCreateAssistantSession() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api<AssistantSession>('/assistant/sessions', { method: 'POST', body: {} }),
    onSuccess: (session) => {
      queryClient.setQueryData<AssistantSessionList>(assistantKeys.sessions(), (current) => ({
        items: [session, ...(current?.items ?? [])],
        nextCursor: null,
      }));
    },
  });
}

export function useRenameAssistantSession() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; title?: string; archived?: boolean }) =>
      api<AssistantSession>(`/assistant/sessions/${input.id}`, {
        method: 'PATCH',
        body: {
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.archived !== undefined ? { archived: input.archived } : {}),
        },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: assistantKeys.sessions() });
    },
  });
}

/** Удаление диалога «крестиком» в списке сессий (18.11): 204, каскад на сервере. */
export function useDeleteAssistantSession() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>(`/assistant/sessions/${id}`, { method: 'DELETE' }),
    onSuccess: (_data, id) => {
      queryClient.removeQueries({ queryKey: assistantKeys.messages(id) });
      void queryClient.invalidateQueries({ queryKey: assistantKeys.sessions() });
    },
  });
}

/** Минимальный запас жизни access-JWT перед запуском прогона ИИ-агента (> maxRunSeconds 240 с, #1855). */
const MIN_ACCESS_TTL_FOR_RUN_SECONDS = 300;

/**
 * Проактивно обновляет access-токен перед стартом прогона ассистента (#1855):
 * если до `exp` осталось < 5 минут, токен мог бы истечь в середине долгого
 * прогона (`maxRunSeconds = 240 с`) и сломать `fastify.inject` серией `UNAUTHENTICATED`.
 */
async function ensureFreshAccessTokenForRun(): Promise<void> {
  const token = useAuthStore.getState().accessToken;
  if (!token) return;
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = base64.length % 4 === 0 ? '' : '='.repeat(4 - (base64.length % 4));
    const parsed = JSON.parse(atob(base64 + pad)) as { exp?: unknown };
    if (typeof parsed.exp !== 'number') return;
    const remainingSec = parsed.exp - Date.now() / 1000;
    if (remainingSec < MIN_ACCESS_TTL_FOR_RUN_SECONDS) {
      // Вызываем без suppressAdminModeToast: иначе при истёкшем adminMode пропустится
      // очистка чувствительного кэша и рассылка свежего токена в соседние вкладки.
      await useAuthStore.getState().tryRefresh();
    }
  } catch {
    // Некорректный или тестовый токен не блокирует отправку — сервер проверит штатно.
  }
}

/**
 * Отправка сообщения (I4: пузырь сотрудника появляется сразу): `POST`
 * отвечает `202 { runId, messageId }`, дальше поток прогона наполняет буфер
 * стора.
 */
export function useSendAssistantMessage() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      sessionId: string;
      text: string;
      context?: { moduleId?: string | null; cardKind?: string | null; cardId?: string | null };
      /** Байпас подтверждений (ADR-0048): действия выполняются сразу. */
      bypass?: boolean;
    }) => {
      await ensureFreshAccessTokenForRun();
      return api<SendAssistantMessageResponse>(`/assistant/sessions/${input.sessionId}/messages`, {
        method: 'POST',
        body: {
          text: input.text,
          ...(input.context ? { context: input.context } : {}),
          ...(input.bypass ? { bypass: true } : {}),
        },
      });
    },
    // Канон оптимистичности (I4) с поправкой на НАБЛЮДАЕМОЕ мигание (18.11):
    // временная строка с клиентским id жила 50–150 мс, потом дважды меняла id
    // (pending → live → серверный) и React ПЕРЕМОНТИРОВАЛ пузырь — окно
    // мерцало. Теперь вопрос встаёт в ленту из живого буфера с СЕРВЕРНЫМ id
    // сразу (POST отвечает за десятки миллисекунд), а id больше не меняется
    // ни при рефетче, ни при завершении прогона. Кэш не трогаем: при ошибке
    // POST текст возвращает композер (канон #124/#248), фантомных строк нет.
    onMutate: async (input) => {
      const key = assistantKeys.messages(input.sessionId);
      // In-flight запрос истории мог бы вернуться ПОСЛЕ старта прогона и
      // затереть свежие строки — отменяем до старта (канон optimistic update).
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<AssistantMessageList>(key);
      return { key, previous };
    },
    onError: (_error, _input, context) => {
      if (!context || !context.previous) return;
      queryClient.setQueryData(context.key, context.previous);
    },
    onSuccess: (response, input) => {
      // Вопрос и строка прогона уже в БД (POST их создал) — история
      // и список сессий (автозаголовок, `lastMessageAt`) подтягиваются сразу,
      // не дожидаясь конца SSE (иначе при «Стоп» заголовок оставался «Новый диалог», #2039).
      void queryClient.invalidateQueries({ queryKey: assistantKeys.messages(input.sessionId) });
      void queryClient.invalidateQueries({ queryKey: assistantKeys.sessions() });
      // Если пользователь уже ушёл в другой диалог или в «Новый диалог» (activeId === null),
      // не перехватываем live-буфер и не открываем фоновый SSE-поток.
      const activeId = useAssistantStore.getState().activeId;
      if (activeId !== input.sessionId) return;
      useAssistantStore.getState().startLive({
        runId: response.runId,
        sessionId: input.sessionId,
        userText: input.text,
        userMessageId: response.messageId,
      });
      const epoch = currentSessionEpoch();
      startRunStream(response.runId, input.sessionId, (info) => {
        if (info.aborted || currentSessionEpoch() !== epoch) return;
        void queryClient.invalidateQueries({ queryKey: assistantKeys.messages(input.sessionId) });
        void queryClient.invalidateQueries({ queryKey: assistantKeys.sessions() });
      });
    },
  });
}

/** Остановить текущий прогон: «Стоп» в шапке или композере окна. */
export function useCancelAssistantRun() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (runId: string) => api(`/assistant/runs/${runId}/cancel`, { method: 'POST' }),
    onMutate: (runId) => {
      const live = useAssistantStore.getState().live;
      return {
        sessionId: live?.runId === runId ? live.sessionId : null,
      };
    },
    onSettled: async (_data, error, runId, context) => {
      // Сервер вместе с текущим прогоном отменяет зарезервированное продолжение —
      // подписываться на него уже незачем; заодно синхронизируем список сессий и
      // историю диалога, в т.ч. если сервер вернул 409 ALREADY_FINISHED (#2039, #2056).
      clearPendingAttach();
      const alreadyFinished =
        error instanceof ApiError && error.code === ErrorCode.ASSISTANT_RUN_ALREADY_FINISHED;
      if (alreadyFinished && context?.sessionId) {
        // Сразу гасим флаг streaming в кэше, чтобы снятие live-буфера не спровоцировало
        // повторный recoverAssistantRun на уже завершённый прогон (#2056).
        qc.setQueryData<AssistantMessageList>(assistantKeys.messages(context.sessionId), (curr) =>
          curr
            ? {
                ...curr,
                items: curr.items.map((item) =>
                  item.runId === runId && item.streaming ? { ...item, streaming: false } : item,
                ),
              }
            : curr,
        );
      }
      void qc.invalidateQueries({ queryKey: assistantKeys.sessions() });
      const messagesSync = context?.sessionId
        ? qc.invalidateQueries({ queryKey: assistantKeys.messages(context.sessionId) })
        : Promise.resolve();
      if (alreadyFinished) {
        await messagesSync;
        // Прогон уже успел завершиться на сервере: после обновления истории убираем
        // синтетическую плашку «Остановлено», не трогая новый прогон (#2056).
        if (useAssistantStore.getState().live?.runId === runId) {
          useAssistantStore.getState().clearLive();
        }
      }
    },
  });
}

/**
 * Прогон, ожидающий подписки: решение по последней карточке пришло, пока
 * исходный ответ ещё печатался. Сервер зарезервировал прогон и вернул его id,
 * но подписка СРАЗУ оборвала бы живой поток вопроса (startRunStream начинается
 * с stopRunStream) — текст ответа исчез бы из ленты. Поэтому подключаемся
 * после завершения текущего потока.
 */
let pendingAttach: { runId: string; sessionId: string } | null = null;

/** Отменить ожидающую подписку (сброс сессии, «Стоп»). */
export function clearPendingAttach(): void {
  pendingAttach = null;
}

function attachNow(runId: string, sessionId: string): void {
  const store = useAssistantStore.getState();
  store.startLive({ runId, sessionId, userText: '', userMessageId: null });
  const epoch = currentSessionEpoch();
  startRunStream(runId, sessionId, (info) => {
    if (info.aborted || currentSessionEpoch() !== epoch) return;
    void queryClient.invalidateQueries({ queryKey: assistantKeys.messages(sessionId) });
    void queryClient.invalidateQueries({ queryKey: assistantKeys.sessions() });
  });
}

// Завершение ЛЮБОГО потока сессии (вопрос, восстановление, продолжение):
// подхватываем отложенную подписку, только если поток завершился сам.
setRunStreamEndHook((sessionId, { aborted }) => {
  if (!aborted) flushPendingAttach(sessionId);
});

/** Подхват отложенной подписки после завершения текущего потока сессии. */
function flushPendingAttach(sessionId: string): void {
  const pending = pendingAttach;
  if (!pending || pending.sessionId !== sessionId) return;
  pendingAttach = null;
  // Пока печатался исходный ответ, сотрудник мог уйти в другой диалог:
  // подписка на невидимую сессию переключила бы окно без его действия.
  if (useAssistantStore.getState().activeId !== sessionId) return;
  attachNow(pending.runId, pending.sessionId);
}

/**
 * Подписка на прогон, запущенный СЕРВЕРОМ без вопроса сотрудника (#916):
 * продолжение после решений по карточкам. Живой буфер создаётся без текста
 * вопроса — история уже содержит предыдущий ход, а новый ответ печатается
 * в потоке и сохраняется в БД.
 */
export function attachAssistantRun(runId: string, sessionId: string): void {
  // Диалог уже переключён или закрыт — не подписываемся на фон чужой сессии.
  if (useAssistantStore.getState().activeId !== sessionId) return;
  const { live } = useAssistantStore.getState();
  // Исходный прогон ещё печатает: подписка сейчас оборвала бы его поток и
  // затёрла буфер (блокер валидации 18.11.2026). Запоминаем и подключаемся
  // на завершении текущего потока.
  if (isRunStreamActive() && live?.sessionId === sessionId && live.runId !== runId) {
    pendingAttach = { runId, sessionId };
    return;
  }
  attachNow(runId, sessionId);
}

/**
 * Подхват незавершённого прогона (скоуп #895): окно закрыли/перезагрузили
 * во время ответа — сервер прогон доведёт, но клиент об этом не знает.
 * Найденное `streaming`-сообщение с `runId` подключаем к потоку с начала
 * журнала (`Last-Event-ID: 0`): дельты пересобирают текст, `tool.*` —
 * строки вызовов; на завершении история перечитывается и живой буфер
 * уступает сохранённой строке по `messageId`.
 */
export function recoverAssistantRun(
  runId: string,
  sessionId: string,
  messageId: string | null,
): void {
  const store = useAssistantStore.getState();
  // При быстром закрытии/открытии панели сохраняем уже показанный пузырь вопроса,
  // пока серверный GET /messages ещё в полёте (#2056).
  const sameRun =
    store.live && store.live.runId === runId && store.live.sessionId === sessionId
      ? store.live
      : null;
  store.startLive({
    runId,
    sessionId,
    userText: sameRun?.userText ?? '',
    userMessageId: sameRun?.userMessageId ?? null,
  });
  store.patchLive({ messageId }, runId);
  const epoch = currentSessionEpoch();
  startRunStream(runId, sessionId, (info) => {
    if (info.aborted || currentSessionEpoch() !== epoch) return;
    void queryClient.invalidateQueries({ queryKey: assistantKeys.messages(sessionId) });
    void queryClient.invalidateQueries({ queryKey: assistantKeys.sessions() });
  });
}

export { mergeLiveMessage };
export { assistantKeys, useAssistantMessages, useAssistantSessions };
// Поток прогона живёт в `assistant-run-stream.ts` (I5); реэкспорт сохраняет
// существующие импорты компонентов и тестов.
export { isRunStreamActive, startRunStream, stopRunStream };

/** Идёт ли прогон в этой сессии (кнопка «Стоп», точки набора). */
export function useIsRunActive(sessionId: string | null): boolean {
  const live = useAssistantStore((state) => state.live);
  return Boolean(live && live.status === 'running' && live.sessionId === sessionId);
}

export type { StreamEvent };
