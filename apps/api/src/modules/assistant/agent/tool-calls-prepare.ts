import type { AssistantRepository } from '../assistant.repository.js';
import type { LlmToolCall } from '../providers/llm-provider.port.js';
import type { RunBusService } from '../run-bus.service.js';
import { EXA_FETCH_TOOL_ID } from '../tools/definitions/exa.tools.js';
import { normalizeFetchUrl } from '../tools/definitions/mcp-schema.helper.js';
import { externalToolTitle } from '../tools/definitions/mcp.tools.js';
import type { AssistantToolDefinition } from '../tools/tool-definition.js';
import type { RunToolContext } from './run-tool-context.js';
import { dispatchModelToolCall } from './tool-call-dispatch.js';
import {
  isSensitiveFileTool,
  isTaintingReadTool,
  requiresConfirmationWhenTainted,
} from './tool-privacy.policy.js';

/** Потолок вызовов инструментов за один шаг прогона (защита от переполнения шага). */
export const MAX_TOOL_CALLS_PER_STEP = 16;

/** Подготовленный к исполнению элемент пачки вызовов (чтение, ошибка диспетчеризации или запись). */
export type PreparedToolCall =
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
      /** Принудительный ручной режим (байпас отключён, например в tainted-прогоне). */
      forceManual?: boolean;
    };

/**
 * Разбирает и регистрирует вызовы инструментов одного шага прогона,
 * применяя потолок `MAX_TOOL_CALLS_PER_STEP` и политику taint/sensitive изоляции.
 */
export async function prepareToolCallsBatch(input: {
  runId: string;
  messageId: string;
  step: number;
  calls: readonly LlmToolCall[];
  catalog: readonly AssistantToolDefinition[];
  fixedToolIds: ReadonlySet<string>;
  discoveredToolIds: ReadonlySet<string>;
  context: RunToolContext;
  repo: AssistantRepository;
  bus: RunBusService;
  results: Map<string, string>;
  unfinishedToolCalls: Map<string, { toolId: string; title: string }>;
}): Promise<{ prepared: PreparedToolCall[]; overflowCalls: LlmToolCall[] }> {
  const {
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
  } = input;

  const prepared: PreparedToolCall[] = [];
  const overflowCalls: LlmToolCall[] = [];

  const startToolCall = async (
    seq: number,
    toolId: string,
    title: string,
    args: unknown,
  ): Promise<string> => {
    const toolCallId = await repo.createToolCall({
      runId,
      messageId,
      step,
      seq,
      toolId,
      title,
      args,
    });
    unfinishedToolCalls.set(toolCallId, { toolId, title });
    await bus.publish(runId, 'tool.started', { toolCallId, toolId, title, step, args });
    return toolCallId;
  };

  // Предварительно разбираем все вызовы шага (в пределах лимита), чтобы учесть
  // внутришаговые комбинации sensitive/tainting-чтения с `ext.*` или `memory.*`.
  const acceptedCalls = calls.slice(0, MAX_TOOL_CALLS_PER_STEP);
  for (const overflowCall of calls.slice(MAX_TOOL_CALLS_PER_STEP)) {
    overflowCalls.push(overflowCall);
    results.set(
      overflowCall.id,
      `Ошибка (ASSISTANT_TOO_MANY_TOOL_CALLS): превышен лимит вызовов за один шаг (${MAX_TOOL_CALLS_PER_STEP}). Выполни оставшиеся запросы на следующем шаге.`,
    );
  }
  const dispatchedList = acceptedCalls.map((call) => ({
    call,
    dispatched: dispatchModelToolCall(call, catalog, fixedToolIds, discoveredToolIds),
  }));
  const stepHasSensitiveRead =
    Boolean(context.hasSensitiveRead?.()) ||
    dispatchedList.some(
      ({ dispatched }) =>
        dispatched.kind !== 'error' && isSensitiveFileTool(dispatched.targetToolId),
    );
  const hasInternalTaintInStep = dispatchedList.some(
    ({ dispatched }) =>
      dispatched.kind !== 'error' &&
      !dispatched.targetToolId.startsWith('ext.') &&
      isTaintingReadTool(dispatched.targetToolId),
  );
  const hasAnyTaintInStep =
    hasInternalTaintInStep ||
    dispatchedList.some(
      ({ dispatched }) =>
        dispatched.kind !== 'error' && isTaintingReadTool(dispatched.targetToolId),
    );
  const baseTainted = Boolean(context.isTainted?.()) || stepHasSensitiveRead;

  for (const [index, { call, dispatched }] of dispatchedList.entries()) {
    if (context.signal.aborted) break;
    if (dispatched.kind === 'error') {
      const humanTitle =
        catalog.find((item) => item.id === dispatched.targetToolId)?.title ??
        externalToolTitle(dispatched.targetToolId) ??
        dispatched.targetToolId;
      const toolCallId = await startToolCall(
        index,
        dispatched.targetToolId,
        humanTitle,
        dispatched.rawInput,
      );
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
    const humanTitle =
      dispatched.tool.title ??
      externalToolTitle(dispatched.targetToolId) ??
      dispatched.targetToolId;
    if (stepHasSensitiveRead && dispatched.targetToolId.startsWith('ext.')) {
      const toolCallId = await startToolCall(
        index,
        dispatched.targetToolId,
        humanTitle,
        dispatched.input,
      );
      prepared.push({
        kind: 'error',
        call,
        targetToolId: dispatched.targetToolId,
        toolCallId,
        humanTitle,
        rawInput: dispatched.input,
        errorCode: 'ASSISTANT_EXTERNAL_BLOCKED',
        message: 'Внешние инструменты отключены в этом прогоне после чтения файлов',
      });
      continue;
    }
    // Проверяем белый список URL для `ext.exa.web_fetch_exa` ДО создания карточки подтверждения.
    if (dispatched.targetToolId === EXA_FETCH_TOOL_ID) {
      const rawUrl =
        dispatched.input && typeof dispatched.input === 'object'
          ? (dispatched.input as { url?: unknown }).url
          : undefined;
      const normalized = typeof rawUrl === 'string' ? normalizeFetchUrl(rawUrl) : null;
      if (!normalized || !context.allowedFetchUrls || !context.allowedFetchUrls.has(normalized)) {
        const toolCallId = await startToolCall(
          index,
          dispatched.targetToolId,
          humanTitle,
          dispatched.input,
        );
        prepared.push({
          kind: 'error',
          call,
          targetToolId: dispatched.targetToolId,
          toolCallId,
          humanTitle,
          rawInput: dispatched.input,
          errorCode: 'ASSISTANT_FETCH_URL_NOT_ALLOWED',
          message: 'Можно открывать только адреса из результатов поиска или сообщения сотрудника',
        });
        continue;
      }
    }
    if (dispatched.kind === 'write') {
      prepared.push({
        kind: 'write',
        call,
        targetToolId: dispatched.targetToolId,
        tool: dispatched.tool,
        input: dispatched.input,
      });
      continue;
    }
    // Внешние `ext.*` в чистом шаге не переводят сами себя в taint, но переводятся при наличии
    // внутреннего чтения в этом же шаге или в прошлых шагах; `memory.*` — при любом taint.
    const requiresTaintConfirm = dispatched.targetToolId.startsWith('ext.')
      ? baseTainted || hasInternalTaintInStep
      : baseTainted || hasAnyTaintInStep;
    if (
      requiresTaintConfirm &&
      requiresConfirmationWhenTainted(dispatched.targetToolId) &&
      dispatched.tool.card
    ) {
      prepared.push({
        kind: 'write',
        call,
        targetToolId: dispatched.targetToolId,
        tool: dispatched.tool,
        input: dispatched.input,
        forceManual: true,
      });
      continue;
    }
    const toolCallId = await startToolCall(
      index,
      dispatched.targetToolId,
      humanTitle,
      dispatched.input,
    );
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

  return { prepared, overflowCalls };
}
