import { useEffect, useRef } from 'react';
import type { AssistantMessage } from '@nodus/contracts';

import { isRunStreamActive, recoverAssistantRun, stopRunStream } from '../api/assistant-api.js';
import { useAssistantStore, type AssistantLiveRun } from './assistant-store.js';

/** Параметры хука жизненного цикла потока и восстановления прогона в панели ассистента (#896, #2056). */
export interface AssistantRunRecoveryParams {
  open: boolean;
  activeId: string | null;
  isMessagesPending: boolean;
  messages: readonly AssistantMessage[] | undefined;
  live: AssistantLiveRun | null;
  refetchMessages?: () => unknown;
}

/**
 * Управляет остановкой SSE-потока при закрытии панели и надёжным подхватом
 * прогона при повторном открытии/перезагрузке (#895, #896, #1489, #2056).
 * Вынесено из `assistant-body.tsx` по I5 (≤ 300 строк).
 */
export function useAssistantRunRecovery({
  open,
  activeId,
  isMessagesPending,
  messages,
  live,
  refetchMessages,
}: AssistantRunRecoveryParams): void {
  const recoveredRef = useRef<string | null>(null);
  const wasOpenRef = useRef(open);

  // Закрытие окна останавливает локальный SSE (сервер доведёт прогон и сохранит ответ),
  // а повторное открытие освежает историю диалога (#2056).
  useEffect(() => {
    if (!open) {
      stopRunStream();
      recoveredRef.current = null;
    } else if (!wasOpenRef.current && activeId) {
      void refetchMessages?.();
    }
    wasOpenRef.current = open;
  }, [open, activeId, refetchMessages]);

  // При реальном размонтировании компонента закрываем активный SSE-поток.
  useEffect(() => () => stopRunStream(), []);

  // Смена диалога сбрасывает отметку подхвата, чтобы при возврате
  // на незавершённый диалог лента заново подписалась на поток.
  useEffect(() => {
    recoveredRef.current = null;
  }, [activeId]);

  useEffect(() => {
    if (!open || !activeId || isMessagesPending) return;
    const last = messages?.at(-1);
    if (isRunStreamActive()) return;
    // Прогон завершился, пока панель была закрыта: уступаем сохранённому ответу ассистента.
    // Проверяем `role === 'assistant'`, чтобы при гонке GET /messages до создания строки ответа
    // не сбросить ещё идущий прогон (#2056).
    if (
      last &&
      last.role === 'assistant' &&
      live &&
      live.sessionId === activeId &&
      live.runId === last.runId &&
      live.status === 'running' &&
      !last.streaming
    ) {
      useAssistantStore.getState().clearLive();
      return;
    }
    // Панель закрывали в первые секунды после отправки (last ещё user), а потом открыли снова:
    // live-буфер остался `running`, но SSE оборван — подхватываем напрямую по `live.runId` (#2056).
    if (
      live &&
      live.sessionId === activeId &&
      live.status === 'running' &&
      recoveredRef.current !== live.runId
    ) {
      recoveredRef.current = live.runId;
      const targetMessageId =
        live.messageId ??
        (last?.role === 'assistant' && last.runId === live.runId ? last.id : null);
      recoverAssistantRun(live.runId, activeId, targetMessageId);
      return;
    }
    if (!last || last.role !== 'assistant' || !last.streaming || !last.runId) return;
    if (live?.runId === last.runId && live.status !== 'running') return;
    if (recoveredRef.current === last.runId) return;
    recoveredRef.current = last.runId;
    recoverAssistantRun(last.runId, activeId, last.id);
  }, [open, activeId, isMessagesPending, messages, live]);
}
