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
  continuationTail: readonly LlmMessage[];
  messages: LlmMessage[];
  resolved: ResolvedProvider;
  active: ActiveRun;
  bus: RunBusService;
  compaction: AssistantCompactionService;
  logger: PinoLogger;
  timeoutMs: number;
  armTimer: (ms: number) => void;
  remainingMainMs: () => number;
}): Promise<boolean> {
  const anchor = input.sourceRows.at(-1)?.id ?? input.currentQuestion?.id;
  if (!anchor || input.active.phase === 'compacting') return false;
  input.active.phase = 'compacting';
  input.armTimer(input.timeoutMs);
  await input.bus.publish(input.runId, 'compaction.started', { afterMessageId: anchor });
  try {
    const compaction = await input.compaction.compactBeforeRun({
      sessionId: input.sessionId,
      sourceRows: input.sourceRows,
      currentQuestion: input.currentQuestion,
      anchorMessageId: anchor,
      resolved: input.resolved,
      signal: input.active.controller.signal,
    });
    if (!compaction) {
      await input.bus.publish(input.runId, 'compaction.failed', {
        message: ui.assistant.compactionFailed,
      });
      return false;
    }
    await input.bus.publish(input.runId, 'compaction.completed', { compaction });
    const fresh = await input.compaction.buildHistory(input.sessionId, input.excludeMessageId);
    input.messages.splice(
      0,
      input.messages.length,
      { role: 'system', content: input.prompt },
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
    input.armTimer(input.remainingMainMs());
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
  armTimer: (ms: number) => void;
}): Promise<AssistantCompaction | null> {
  input.active.phase = 'compacting';
  input.armTimer(input.timeoutMs);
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
      signal: input.active.controller.signal,
    });
    await input.bus.publish(input.runId, 'compaction.completed', { compaction });
    return compaction;
  } catch (error) {
    input.logger.warn({ err: error, runId: input.runId }, 'Post-run compaction failed');
    await input.bus.publish(input.runId, 'compaction.failed', {
      message: ui.assistant.compactionFailed,
    });
    return null;
  } finally {
    input.active.phase = 'answering';
  }
}
