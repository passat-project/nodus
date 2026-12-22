import type { AssistantToolCall } from '@nodus/contracts';

import { useAssistantStore } from '../model/assistant-store.js';
import { parseRunEventData } from '../model/assistant-stream.js';
import { assistantToolLabel } from '../components/assistant-tool-label.js';

/** Применяет событие SSE-журнала к живому буферу стора и возвращает обновлённый `lastEventId`. */
export function applyRunStreamEvent(
  runId: string,
  sessionId: string,
  id: string | undefined,
  event: string | undefined,
  data: string,
  currentLast: number,
  onTerminal: () => void,
): number {
  let payload: unknown;
  try {
    payload = JSON.parse(data);
  } catch {
    return currentLast;
  }
  const seq = Number((payload as { seq?: number }).seq ?? id ?? 0);
  const type = (payload as { type?: string }).type ?? event ?? '';
  const parsed = parseRunEventData(payload);
  if (!parsed.success) return currentLast;
  const live = useAssistantStore.getState();
  switch (parsed.data.type) {
    case 'run.started':
      live.patchLive({ messageId: parsed.data.messageId, model: parsed.data.model }, runId);
      break;
    case 'message.delta':
      live.appendDelta('text', parsed.data.text, runId);
      break;
    case 'reasoning.delta':
      live.appendDelta('reasoning', parsed.data.text, runId);
      break;
    case 'message.note':
      live.commitNote({ step: parsed.data.step, text: parsed.data.text }, runId);
      break;
    case 'tool.started':
      live.upsertTool(toolFromEvent(parsed.data, 'running'), runId);
      break;
    case 'tool.finished':
      live.upsertTool(toolFromEvent(parsed.data, parsed.data.status), runId);
      break;
    case 'action.proposed':
    case 'action.executed':
    case 'action.cancelled':
    case 'action.failed':
    case 'action.undone':
      live.upsertAction(parsed.data.action, sessionId);
      break;
    case 'message.completed':
      // Ответ виден, но поток может продолжить cache-safe сжатием (#1489).
      live.patchLive(
        {
          text: parsed.data.text,
          reasoning: parsed.data.reasoning ?? '',
          ...(parsed.data.notes ? { notes: parsed.data.notes } : {}),
          workMs: parsed.data.workMs ?? null,
        },
        runId,
      );
      break;
    case 'compaction.started':
      live.patchLive(
        {
          compacting: true,
          compactionAfterMessageId: parsed.data.afterMessageId,
          compactionError: null,
        },
        runId,
      );
      break;
    case 'compaction.completed':
      live.patchLive(
        {
          compacting: false,
          compaction: parsed.data.compaction,
        },
        runId,
      );
      break;
    case 'compaction.failed':
      live.patchLive(
        {
          compacting: false,
          compactionError: parsed.data.message,
        },
        runId,
      );
      break;
    case 'run.completed':
      live.patchLive(
        {
          status: 'done',
          compacting: false,
          inputTokens: parsed.data.inputTokens,
          outputTokens: parsed.data.outputTokens,
        },
        runId,
      );
      onTerminal();
      break;
    case 'run.error':
      // Длительность до сбоя: без неё свёрнутая строка хода вживую была бы
      // короче, чем после перечитывания истории (#1422).
      if (parsed.data.workMs != null) live.patchLive({ workMs: parsed.data.workMs }, runId);
      live.finishLive('error', { code: parsed.data.code, message: parsed.data.message }, runId);
      onTerminal();
      break;
    case 'run.cancelled':
      if (parsed.data.workMs != null) live.patchLive({ workMs: parsed.data.workMs }, runId);
      live.finishLive('cancelled', undefined, runId);
      onTerminal();
      break;
  }
  void type;
  // Терминальные события закрывают поток на сервере — локально тоже.
  return Number.isFinite(seq) && seq > currentLast ? seq : currentLast;
}

/** Преобразует событие `tool.started` / `tool.finished` в карточку вызова для ленты. */
function toolFromEvent(
  data: { toolCallId: string; toolId: string; status?: string; args?: unknown },
  status: 'running' | 'done' | 'error',
): AssistantToolCall {
  const payload = data as unknown as {
    toolCallId: string;
    toolId: string;
    title?: string;
    step?: number;
    args?: Record<string, unknown> | null;
    resultPreview?: string | null;
    durationMs?: number | null;
    errorCode?: string | null;
    href?: string | null;
    hrefLabel?: string | null;
  };
  return {
    id: payload.toolCallId,
    toolId: payload.toolId,
    title: assistantToolLabel(payload.toolId, payload.title),
    step: payload.step ?? 0,
    status,
    args: payload.args ?? null,
    resultPreview: payload.resultPreview ?? null,
    durationMs: payload.durationMs ?? null,
    errorCode: payload.errorCode ?? null,
    href: payload.href ?? null,
    hrefLabel: payload.hrefLabel ?? null,
  };
}
