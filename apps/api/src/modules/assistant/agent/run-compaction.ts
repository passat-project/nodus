import { ui, type AssistantCompaction } from '@nodus/contracts';
import type { PinoLogger } from 'nestjs-pino';

import type { HistoryMessageRow } from '../assistant.repository.js';
import type { ResolvedProvider } from '../providers/ai-settings.service.js';
import type { LlmMessage, LlmToolDefinition } from '../providers/llm-provider.port.js';
import type { RunBusService } from '../run-bus.service.js';
import type { AssistantCompactionService } from './compaction.service.js';
import type { ActiveRun } from './run-failure.js';

/**
 * Оркестрация cache-safe сжатия вокруг ответа (#1489): вынесена из
 * `agent-runner.service.ts` по I5 — цикл остаётся диспетчером шагов.
 */

export async function compactBeforeStep(input: {
  runId: string;
  sessionId: string;
  excludeMessageId: string;
  sourceRows: readonly HistoryMessageRow[];
  currentQuestion: HistoryMessageRow | null;
  prompt: string;
  /** Неавторитетное `user`-сообщение личного блокнота (сохраняется при пересборке контекста). */
  memoryMessage?: LlmMessage | null;
  continuationTail: readonly LlmMessage[];
  messages: LlmMessage[];
  resolved: ResolvedProvider;
  active: ActiveRun;
  bus: RunBusService;
  compaction: AssistantCompactionService;
  logger: PinoLogger;
  timeoutMs: number;
}): Promise<boolean> {
  // Сжимаем только предшествующую историю: при пустом `sourceRows` якорить на текущем вопросе нельзя.
  const anchor = input.sourceRows.at(-1)?.id;
  if (!anchor || input.active.phase === 'compacting') return false;
  input.active.phase = 'compacting';
  // Дочерний сигнал таймаута сжатия: его истечение не прерывает основной контроллер прогона.
  const compactionSignal = AbortSignal.any([
    input.active.controller.signal,
    AbortSignal.timeout(input.timeoutMs),
  ]);
  await input.bus.publish(input.runId, 'compaction.started', { afterMessageId: anchor });
  try {
    const compaction = await input.compaction.compactBeforeRun({
      sessionId: input.sessionId,
      sourceRows: input.sourceRows,
      currentQuestion: input.currentQuestion,
      anchorMessageId: anchor,
      resolved: input.resolved,
      signal: compactionSignal,
      userSignal: input.active.controller.signal,
    });
    if (!compaction) {
      await input.bus.publish(input.runId, 'compaction.failed', {
        message: ui.assistant.compactionFailed,
      });
      return false;
    }
    // В поток событий пишем метаданные сжатия без полного тела дайджеста.
    await input.bus.publish(input.runId, 'compaction.completed', {
      compaction: { ...compaction, digest: '' },
    });
    const fresh = await input.compaction.buildHistory(input.sessionId, input.excludeMessageId);
    input.messages.splice(
      0,
      input.messages.length,
      { role: 'system', content: input.prompt },
      ...(input.memoryMessage ? [input.memoryMessage] : []),
      ...fresh.prior,
      ...input.continuationTail,
    );
    return true;
  } catch (error) {
    input.logger.warn({ err: error, runId: input.runId }, 'Pre-run compaction failed');
    if (!input.active.controller.signal.aborted) {
      await input.bus.publish(input.runId, 'compaction.failed', {
        message: ui.assistant.compactionFailed,
      });
    }
    return false;
  } finally {
    input.active.phase = 'answering';
  }
}

export async function compactAfterAnswer(input: {
  runId: string;
  sessionId: string;
  afterMessageId: string;
  finalText: string;
  resolved: ResolvedProvider;
  tools: readonly LlmToolDefinition[];
  prefixMessages: readonly LlmMessage[];
  contextRows: readonly HistoryMessageRow[];
  contextTokens: number;
  active: ActiveRun;
  bus: RunBusService;
  compaction: AssistantCompactionService;
  logger: PinoLogger;
  timeoutMs: number;
}): Promise<AssistantCompaction | null> {
  input.active.phase = 'compacting';
  const compactionSignal = AbortSignal.any([
    input.active.controller.signal,
    AbortSignal.timeout(input.timeoutMs),
  ]);
  await input.bus.publish(input.runId, 'compaction.started', {
    afterMessageId: input.afterMessageId,
  });
  try {
    const compaction = await input.compaction.compactAfterRun({
      sessionId: input.sessionId,
      afterMessageId: input.afterMessageId,
      finalText: input.finalText,
      resolved: input.resolved,
      tools: input.tools,
      prefixMessages: input.prefixMessages,
      contextRows: input.contextRows,
      contextTokens: input.contextTokens,
      signal: compactionSignal,
      userSignal: input.active.controller.signal,
    });
    // В журнал событий прогона передаём только метаданные сжатия без текста дайджеста.
    await input.bus.publish(input.runId, 'compaction.completed', {
      compaction: { ...compaction, digest: '' },
    });
    return compaction;
  } catch (error) {
    if (input.active.controller.signal.aborted && input.active.reason === 'user') {
      throw error;
    }
    input.logger.warn({ err: error, runId: input.runId }, 'Post-run compaction failed');
    if (!input.active.controller.signal.aborted) {
      await input.bus.publish(input.runId, 'compaction.failed', {
        message: ui.assistant.compactionFailed,
      });
    }
    return null;
  } finally {
    input.active.phase = 'answering';
  }
}
