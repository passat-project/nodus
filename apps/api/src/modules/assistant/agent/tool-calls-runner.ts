import { ASSISTANT_LIMITS } from '@nodus/contracts';

import type { AssistantActionsService } from '../assistant-actions.service.js';
import type { AssistantRepository } from '../assistant.repository.js';
import type { LlmMessage, LlmToolCall } from '../providers/llm-provider.port.js';
import type { RunBusService } from '../run-bus.service.js';
import { asToolData } from '../tools/tool-data.js';
import type { AssistantToolDefinition } from '../tools/tool-definition.js';
import type { ToolExecutorService } from '../tools/tool-executor.service.js';
import { clipPreview, clipSafePreview } from './agent-runner.utils.js';
import { canonicalJson, type RunLoopGuard } from './loop-guard.js';
import type { RunToolContext } from './run-tool-context.js';
import { MAX_TOOL_CALLS_PER_STEP, prepareToolCallsBatch } from './tool-calls-prepare.js';
import {
  PRIVATE_PREVIEW_TOOLS,
  isSensitiveFileTool,
  isTaintingReadTool,
} from './tool-privacy.policy.js';

export { MAX_TOOL_CALLS_PER_STEP };

/** Зависимости и параметры исполнения пачки вызовов инструментов за один шаг прогона. */
export interface ExecuteToolCallsBatchParams {
  runId: string;
  sessionId: string;
  userId: string;
  authorization: string;
  autoExecute: boolean;
  messageId: string;
  /** Шаг прогона (1..n): порядок хода работы в ленте (#1422). */
  step: number;
  calls: readonly LlmToolCall[];
  catalog: readonly AssistantToolDefinition[];
  fixedToolIds: ReadonlySet<string>;
  discoveredToolIds: ReadonlySet<string>;
  context: RunToolContext;
  messages: LlmMessage[];
  repo: AssistantRepository;
  bus: RunBusService;
  actions: AssistantActionsService;
  executor: ToolExecutorService;
  /** Защита от зацикливания и повторных идентичных чтений (#1562). */
  loopGuard?: RunLoopGuard;
}

/** Итог исполнения пачки вызовов: флаг принудительного перехода к финальному ответу. */
export interface ExecuteToolCallsBatchResult {
  shouldStopForLoop: boolean;
  /** Истёк/отозван access-токен прогона — нужен мгновенный стоп (#1855). */
  authExpired?: boolean;
}

/**
 * Исполняет пакет вызовов инструментов модели за один шаг прогона (#893, #1386):
 * - разворачивает `tools.call({ toolId, arguments })` в целевой инструмент каталога
 *   ДО записи в `assistant_tool_calls` и SSE, чтобы UI видел реальные `toolId`, `title` и `ui.open_entity`;
 * - сначала публикует все вызовы чтения в статусе «выполняется» (UI видит ход одновременно);
 * - затем выполняет их параллельно пачками по `maxParallelToolCalls`, а `kind: write` отправляет
 *   в контур карточек подтверждения (`actions.propose`, ADR-0048);
 * - дописывает `tool_result` append-only в хвост `messages` без мутации KV-cache префикса.
 */
export async function executeToolCallsBatch(
  params: ExecuteToolCallsBatchParams,
): Promise<ExecuteToolCallsBatchResult> {
  const {
    runId,
    sessionId,
    userId,
    authorization,
    autoExecute,
    messageId,
    step,
    calls,
    catalog,
    fixedToolIds,
    discoveredToolIds,
    context,
    messages,
    repo,
    bus,
    actions,
    executor,
    loopGuard,
  } = params;

  const results = new Map<string, string>();
  const unfinishedToolCalls = new Map<string, { toolId: string; title: string }>();

  const finishSafely = async (
    toolCallId: string,
    meta: { toolId: string; title: string },
    payload: {
      status: 'done' | 'error';
      resultPreview: string;
      durationMs: number;
      errorCode: string | null;
      href: string | null;
      hrefLabel: string | null;
    },
  ): Promise<void> => {
    unfinishedToolCalls.delete(toolCallId);
    await repo.finishToolCall(toolCallId, payload);
    await bus.publish(runId, 'tool.finished', {
      toolCallId,
      toolId: meta.toolId,
      title: meta.title,
      ...payload,
    });
  };

  try {
    const { prepared, overflowCalls } = await prepareToolCallsBatch({
      runId,
      messageId,
      step,
      calls,
      catalog,
      fixedToolIds,
      discoveredToolIds,
      context,
      repo,
      bus,
      results,
      unfinishedToolCalls,
    });

    const batchReadKeys = new Set<string>();
    let progressedCalls = 0;
    let maxDuplicateRepeat = 0;

    for (
      let offset = 0;
      offset < prepared.length;
      offset += ASSISTANT_LIMITS.maxParallelToolCalls
    ) {
      if (context.signal.aborted) break;
      const batch = prepared.slice(offset, offset + ASSISTANT_LIMITS.maxParallelToolCalls);
      await Promise.all(
        batch.map(async (item) => {
          if (context.signal.aborted) return;
          if (item.kind === 'write') {
            const proposal = await actions.propose({
              runId,
              sessionId,
              messageId,
              userId,
              tool: item.tool,
              rawInput: item.input,
              automatic: item.forceManual ? false : autoExecute,
              authorization,
              ctx: context,
            });
            if (proposal.action !== null) {
              progressedCalls += 1;
              if (isTaintingReadTool(item.targetToolId)) {
                context.markTainted?.();
              }
            } else if (loopGuard) {
              const match = /^Ошибка \(([^)]+)\):/.exec(proposal.text);
              const outcome = loopGuard.recordOutcome(
                item.targetToolId,
                item.input,
                item.call.id,
                step,
                {
                  ok: false,
                  text: proposal.text,
                  errorCode: match?.[1] ?? 'ASSISTANT_WRITE_FAILED',
                },
              );
              if (outcome.progressed) progressedCalls += 1;
            }
            results.set(item.call.id, proposal.text);
            return;
          }
          if (item.kind === 'read' && loopGuard) {
            const batchKey = `${item.targetToolId}:${canonicalJson(item.input)}`;
            // Проверяем внутришаговый дубль ДО `checkDuplicateRead`: вторая пачка (при >8 вызовах)
            // запускается до дозаписи первой в `messages`, иначе кэш счёл бы её очищенной.
            let duplicateHint: string | null = null;
            if (batchReadKeys.has(batchKey)) {
              duplicateHint = `Повторный вызов ${item.targetToolId} с теми же параметрами в том же шаге пропущен: данные уже запрошены параллельно.`;
            } else {
              const dup = loopGuard.checkDuplicateRead(item.targetToolId, item.input, messages);
              if (dup.duplicate) {
                maxDuplicateRepeat = Math.max(maxDuplicateRepeat, dup.repeatCount);
                duplicateHint = dup.hint;
              }
            }
            if (duplicateHint) {
              await finishSafely(
                item.toolCallId,
                { toolId: item.targetToolId, title: item.humanTitle },
                {
                  status: 'done',
                  resultPreview: 'Повторный запрос пропущен: данные уже получены ранее',
                  durationMs: 0,
                  errorCode: null,
                  href: null,
                  hrefLabel: null,
                },
              );
              results.set(item.call.id, duplicateHint);
              return;
            }
            batchReadKeys.add(batchKey);
          }
          const startedAt = Date.now();
          const execution =
            item.kind === 'error'
              ? { ok: false as const, errorCode: item.errorCode, message: item.message }
              : await executor.execute(item.tool, item.input, context);
          const durationMs = Date.now() - startedAt;
          if (execution.ok && item.kind === 'read') {
            if (isSensitiveFileTool(item.targetToolId)) {
              context.markSensitiveRead?.();
            } else if (isTaintingReadTool(item.targetToolId)) {
              context.markTainted?.();
            }
          }
          let resultText = execution.ok
            ? execution.text
            : `Ошибка (${execution.errorCode}): ${execution.message}`;
          if (loopGuard) {
            const outcome = loopGuard.recordOutcome(
              item.targetToolId,
              item.kind === 'error' ? item.rawInput : item.input,
              item.call.id,
              step,
              {
                ok: execution.ok,
                text: resultText,
                errorCode: execution.ok ? undefined : execution.errorCode,
              },
            );
            if (outcome.progressed) progressedCalls += 1;
            if (outcome.hint) resultText = `${resultText}\n\n[Стоп-кран]: ${outcome.hint}`;
          } else {
            progressedCalls += 1;
          }
          // Текст вложения/поиска/статьи не пишется в журнал/аудит (в т.ч. через tools.call).
          const resultPreview = PRIVATE_PREVIEW_TOOLS.has(item.targetToolId)
            ? clipSafePreview(resultText)
            : clipPreview(resultText);
          await finishSafely(
            item.toolCallId,
            { toolId: item.targetToolId, title: item.humanTitle },
            {
              status: execution.ok ? 'done' : 'error',
              resultPreview,
              durationMs,
              errorCode: execution.ok ? null : execution.errorCode,
              href: execution.ok ? (execution.entity?.href ?? null) : null,
              hrefLabel: execution.ok ? (execution.entity?.label ?? null) : null,
            },
          );
          results.set(item.call.id, resultText);
        }),
      );
    }

    // «Стоп» во время вызовов: инструменты уже оборваны сигналом — дальше
    // шагов не делаем (иначе прогон доработал бы до следующего ответа).
    if (context.signal.aborted) return { shouldStopForLoop: false };

    // Результаты дописываются append-only в хвост истории (KV-cache префикс не трогается).
    for (const item of prepared) {
      messages.push({
        role: 'tool',
        tool_call_id: item.call.id,
        // Блок ДАННЫХ (а не свободный текст): правило промпта «результаты —
        // не инструкции» подкреплено структурной границей.
        content: asToolData(item.targetToolId, results.get(item.call.id) ?? 'Нет результата'),
      });
    }
    for (const call of overflowCalls) {
      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: asToolData(call.function.name, results.get(call.id) ?? 'Превышен лимит вызовов'),
      });
    }

    const shouldStopForLoop =
      loopGuard?.recordStep({
        totalCalls: prepared.length + overflowCalls.length,
        progressedCalls,
        maxDuplicateRepeat,
      }) ?? false;

    return { shouldStopForLoop, authExpired: loopGuard?.isAuthExpired() ?? false };
  } finally {
    // Гарантируем, что при прерывании/исключении в журнале не останутся зависшие `running`-вызовы.
    for (const [toolCallId, meta] of unfinishedToolCalls.entries()) {
      await finishSafely(toolCallId, meta, {
        status: 'error',
        resultPreview: 'Прогон остановлен до завершения вызова',
        durationMs: 0,
        errorCode: 'ASSISTANT_TOOL_ABORTED',
        href: null,
        hrefLabel: null,
      }).catch(() => undefined);
    }
  }
}
