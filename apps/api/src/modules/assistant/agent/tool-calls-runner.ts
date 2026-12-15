import { ASSISTANT_LIMITS } from '@nodus/contracts';

import type { AssistantActionsService } from '../assistant-actions.service.js';
import type { AssistantRepository } from '../assistant.repository.js';
import type { LlmMessage, LlmToolCall } from '../providers/llm-provider.port.js';
import type { RunBusService } from '../run-bus.service.js';
import { externalToolTitle } from '../tools/definitions/mcp.tools.js';
import { asToolData } from '../tools/tool-data.js';
import type { AssistantToolDefinition, ToolContext } from '../tools/tool-definition.js';
import type { ToolExecutorService } from '../tools/tool-executor.service.js';
import { clipPreview, clipSafePreview } from './agent-runner.utils.js';
import { canonicalJson, type RunLoopGuard } from './loop-guard.js';
import { dispatchModelToolCall } from './tool-call-dispatch.js';

/** Результаты этих инструментов содержат персональные данные документа:
 *  в журнал прогона идёт только шапка, не текст (#922, #1246, ADR-0050). */
const PRIVATE_PREVIEW_TOOLS: ReadonlySet<string> = new Set([
  'files.extract_text',
  'files.search_in_file',
  'files.read_pages',
  'search.query',
  'kb.get_page',
]);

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
  context: ToolContext;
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
}

/** Подготовленный к исполнению элемент пачки вызовов (чтение, ошибка диспетчеризации или запись). */
type PreparedToolCall =
  | {
      kind: 'read';
      call: LlmToolCall;
      targetToolId: string;
      tool: AssistantToolDefinition;
      toolCallId: string;
      input: unknown;
      humanTitle: string;
    }
  | {
      kind: 'error';
      call: LlmToolCall;
      targetToolId: string;
      toolCallId: string;
      humanTitle: string;
      rawInput: unknown;
      errorCode: string;
      message: string;
    }
  | {
      kind: 'write';
      call: LlmToolCall;
      targetToolId: string;
      tool: AssistantToolDefinition;
      input: unknown;
    };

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

  const prepared: PreparedToolCall[] = [];
  for (const [index, call] of calls.entries()) {
    const dispatched = dispatchModelToolCall(call, catalog, fixedToolIds, discoveredToolIds);
    if (dispatched.kind === 'write') {
      // Карточка действия — самостоятельный элемент ленты; строка вызова
      // не дублирует её (иначе сотрудник видит действие дважды).
      prepared.push({
        kind: 'write',
        call,
        targetToolId: dispatched.targetToolId,
        tool: dispatched.tool,
        input: dispatched.input,
      });
      continue;
    }
    if (dispatched.kind === 'error') {
      const humanTitle =
        catalog.find((item) => item.id === dispatched.targetToolId)?.title ??
        externalToolTitle(dispatched.targetToolId) ??
        dispatched.targetToolId;
      const toolCallId = await repo.createToolCall({
        runId,
        messageId,
        step,
        seq: index,
        toolId: dispatched.targetToolId,
        title: humanTitle,
        args: dispatched.rawInput,
      });
      await bus.publish(runId, 'tool.started', {
        toolCallId,
        toolId: dispatched.targetToolId,
        title: humanTitle,
        step,
        args: dispatched.rawInput,
      });
      prepared.push({
        kind: 'error',
        call,
        targetToolId: dispatched.targetToolId,
        toolCallId,
        humanTitle,
        rawInput: dispatched.rawInput,
        errorCode: dispatched.errorCode,
        message: dispatched.message,
      });
      continue;
    }
    // Человекочитаемое название — ОДНО на весь жизненный цикл вызова (включая
    // развёрнутые вызовы `tools.call`, чтобы UI видел реальный инструмент и `ui.open_entity`).
    const humanTitle =
      dispatched.tool.title ??
      externalToolTitle(dispatched.targetToolId) ??
      dispatched.targetToolId;
    const toolCallId = await repo.createToolCall({
      runId,
      messageId,
      step,
      seq: index,
      toolId: dispatched.targetToolId,
      title: humanTitle,
      args: dispatched.input,
    });
    await bus.publish(runId, 'tool.started', {
      toolCallId,
      toolId: dispatched.targetToolId,
      title: humanTitle,
      step,
      args: dispatched.input,
    });
    prepared.push({
      kind: 'read',
      call,
      targetToolId: dispatched.targetToolId,
      tool: dispatched.tool,
      toolCallId,
      input: dispatched.input,
      humanTitle,
    });
  }

  const results = new Map<string, string>();
  const batchReadKeys = new Set<string>();
  let progressedCalls = 0;
  let maxDuplicateRepeat = 0;

  for (let offset = 0; offset < prepared.length; offset += ASSISTANT_LIMITS.maxParallelToolCalls) {
    const batch = prepared.slice(offset, offset + ASSISTANT_LIMITS.maxParallelToolCalls);
    await Promise.all(
      batch.map(async (item) => {
        if (item.kind === 'write') {
          const proposal = await actions.propose({
            runId,
            sessionId,
            messageId,
            userId,
            tool: item.tool,
            rawInput: item.input,
            automatic: autoExecute,
            authorization,
            ctx: context,
          });
          progressedCalls += 1;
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
            const resultPreview = 'Повторный запрос пропущен: данные уже получены ранее';
            await repo.finishToolCall(item.toolCallId, {
              status: 'done',
              resultPreview,
              durationMs: 0,
              errorCode: null,
              href: null,
              hrefLabel: null,
            });
            await bus.publish(runId, 'tool.finished', {
              toolCallId: item.toolCallId,
              toolId: item.targetToolId,
              title: item.humanTitle,
              status: 'done',
              resultPreview,
              durationMs: 0,
              errorCode: null,
              href: null,
              hrefLabel: null,
            });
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
        const resultText = execution.ok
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
        } else {
          progressedCalls += 1;
        }
        // Текст вложения/поиска/статьи не пишется в журнал/аудит (в т.ч. через tools.call).
        const resultPreview = PRIVATE_PREVIEW_TOOLS.has(item.targetToolId)
          ? clipSafePreview(resultText)
          : clipPreview(resultText);
        await repo.finishToolCall(item.toolCallId, {
          status: execution.ok ? 'done' : 'error',
          resultPreview,
          durationMs,
          errorCode: execution.ok ? null : execution.errorCode,
          href: execution.ok ? (execution.entity?.href ?? null) : null,
          hrefLabel: execution.ok ? (execution.entity?.label ?? null) : null,
        });
        await bus.publish(runId, 'tool.finished', {
          toolCallId: item.toolCallId,
          toolId: item.targetToolId,
          title: item.humanTitle,
          status: execution.ok ? 'done' : 'error',
          resultPreview,
          durationMs,
          errorCode: execution.ok ? null : execution.errorCode,
          href: execution.ok ? (execution.entity?.href ?? null) : null,
          hrefLabel: execution.ok ? (execution.entity?.label ?? null) : null,
        });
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

  const shouldStopForLoop =
    loopGuard?.recordStep({
      totalCalls: prepared.length,
      progressedCalls,
      maxDuplicateRepeat,
    }) ?? false;

  return { shouldStopForLoop };
}
