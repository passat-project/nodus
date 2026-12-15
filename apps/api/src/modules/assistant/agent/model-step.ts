import type { PinoLogger } from 'nestjs-pino';

import {
  LlmProviderError,
  type LlmMessage,
  type LlmStreamEvent,
  type LlmToolCall,
} from '../providers/llm-provider.port.js';
import type { toLlmTools } from '../tools/tool-schema.js';
import { PROVIDER_RETRY_DELAYS_MS, addTokens, describeCause } from './agent-runner.utils.js';
import { abortReason, type ActiveRun } from './run-failure.js';

/**
 * Исполнение одного стримингового шага модели с ретраями до первого события
 * (#893, #1562). Вынесено из `agent-runner.service.ts` по I5, чтобы главный
 * сервис оставался компактным оркестратором прогона.
 */

export interface ModelStepInput {
  runId: string;
  sessionId: string;
  resolved: {
    provider: { streamChat: (request: never) => AsyncIterable<LlmStreamEvent> };
    modelId: string;
    model: { extra?: Record<string, unknown> };
  };
  messages: LlmMessage[];
  tools: ReturnType<typeof toLlmTools>;
  step: number;
  active: ActiveRun;
  logger: PinoLogger;
  onTextDelta: (delta: string) => void;
  onReasoningDelta: (delta: string) => void;
  onUsage: (usage: {
    inputTokens: number | null;
    outputTokens: number | null;
    cachedInputTokens?: number | null;
  }) => void;
}

/** Выполняет один стриминговый шаг LLM, собирая дельты, вызовы инструментов и телеметрию usage. */
export async function streamModelStep(
  input: ModelStepInput,
): Promise<{ stepText: string; calls: LlmToolCall[] }> {
  const calls: LlmToolCall[] = [];
  let stepText = '';
  let stepInputTokens: number | null = null;
  let stepCachedTokens: number | null = null;

  let received = false;
  const stream = streamWithRetry(
    input.resolved,
    {
      model: input.resolved.modelId,
      messages: input.messages,
      tools: input.tools,
      sessionId: input.sessionId,
      extra: input.resolved.model.extra,
    },
    input.active,
    input.logger,
    () => received,
    () => {
      received = true;
    },
  );
  for await (const event of stream) {
    // Отмена проверяется на каждом событии, а не только силами провайдера.
    if (input.active.controller.signal.aborted) throw abortReason(input.active);
    received = true;
    if (event.type === 'text.delta') {
      stepText += event.text;
      input.onTextDelta(event.text);
    } else if (event.type === 'reasoning.delta') {
      input.onReasoningDelta(event.text);
    } else if (event.type === 'tool_call') {
      calls.push(event.call);
    } else if (event.type === 'usage') {
      stepInputTokens = addTokens(stepInputTokens, event.inputTokens);
      stepCachedTokens = addTokens(stepCachedTokens, event.cachedInputTokens ?? null);
      input.onUsage(event);
    }
  }
  if (stepInputTokens !== null) {
    const stepCacheHitPct =
      stepInputTokens > 0 && stepCachedTokens !== null
        ? Math.round((stepCachedTokens / stepInputTokens) * 1000) / 10
        : null;
    input.logger.info(
      {
        runId: input.runId,
        sessionId: input.sessionId,
        step: input.step,
        model: input.resolved.modelId,
        inputTokens: stepInputTokens,
        cachedInputTokens: stepCachedTokens,
        cacheHitPct: stepCacheHitPct,
        toolCalls: calls.length,
      },
      'Assistant LLM step completed',
    );
  }
  return { stepText, calls };
}

/**
 * Поток провайдера с повторами, пока шаг не начал печатать (текст не
 * начат — повтор безопасен): пауза между попытками — экспоненциальная,
 * отмена и таймаут прогона прерывают ожидание.
 */
async function* streamWithRetry(
  resolved: {
    provider: { streamChat: (request: never) => AsyncIterable<LlmStreamEvent> };
    modelId: string;
  },
  request: Record<string, unknown>,
  active: ActiveRun,
  logger: PinoLogger,
  hasReceived: () => boolean,
  markReceived: () => void,
): AsyncIterable<LlmStreamEvent> {
  let attempt = 0;
  for (;;) {
    attempt += 1;
    try {
      for await (const event of resolved.provider.streamChat({
        ...request,
        signal: active.controller.signal,
      } as never)) {
        markReceived();
        yield event;
      }
      return;
    } catch (error) {
      const transient =
        error instanceof LlmProviderError &&
        (error.code === 'provider_unavailable' || error.code === 'provider_error');
      const delay = PROVIDER_RETRY_DELAYS_MS[attempt - 1];
      if (delay === undefined || hasReceived() || !transient) throw error;
      if (active.controller.signal.aborted) throw abortReason(active);
      logger.warn(
        { err: error, cause: describeCause(error), attempt },
        'Provider step failed before first event, retrying',
      );
      await waitRetryDelay(delay, active);
    }
  }
}

/** Пауза перед повтором, немедленно прерываемая отменой или таймаутом прогона. */
function waitRetryDelay(delayMs: number, active: ActiveRun): Promise<void> {
  if (active.controller.signal.aborted) return Promise.reject(abortReason(active));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortReason(active));
    };
    const timer = setTimeout(() => {
      active.controller.signal.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);
    active.controller.signal.addEventListener('abort', onAbort, { once: true });
  });
}
