import type { PinoLogger } from 'nestjs-pino';

import type { AssistantMemoryService } from '../assistant-memory.service.js';
import {
  createEmptySecuritySlot,
  RequestSecurityContext,
} from '../../../core/http/request-security-context.js';
import type { AssistantRepository } from '../assistant.repository.js';
import type { McpSettingsService } from '../mcp/mcp-settings.service.js';
import type { ResolvedProvider } from '../providers/ai-settings.service.js';
import type { LlmMessage, LlmToolDefinition } from '../providers/llm-provider.port.js';
import type { RunBusService } from '../run-bus.service.js';
import { buildCatalog } from '../tools/catalog.js';
import { externalMcpTools } from '../tools/definitions/mcp.tools.js';
import type { AssistantToolDefinition } from '../tools/tool-definition.js';
import type { ToolExecutorService } from '../tools/tool-executor.service.js';
import { toLlmTools } from '../tools/tool-schema.js';
import type { ToolSemanticSearchService } from '../tools/tool-semantic-search.service.js';
import type { RunParams } from './agent-runner.service.js';
import type { AssistantCompactionService } from './compaction.service.js';
import {
  compactionThresholdTokens,
  estimateMessagesTokens,
  resolveContextWindow,
} from './context-budget.js';
import { compactBeforeStep } from './run-compaction.js';
import type { ActiveRun } from './run-failure.js';
import { continuationPrompt, fixedCoreTools } from './run-routing.js';
import { buildRunToolContext, type RunToolContext } from './run-tool-context.js';
import { buildMemoryUserMessage, buildSystemPrompt, companyToday } from './system-prompt.js';
import { isSensitiveFileTool, isTaintingReadTool } from './tool-privacy.policy.js';

/** Подготовленное окружение и начальный контекст прогона (каталог, история, сжатие, toolContext). */
export interface PreparedRunContext {
  toolsAll: readonly AssistantToolDefinition[];
  fixedToolIds: ReadonlySet<string>;
  fixedTools: LlmToolDefinition[];
  discoveredToolIds: Set<string>;
  windowTokens: number;
  thresholdTokens: number;
  history: Awaited<ReturnType<AssistantCompactionService['buildHistory']>>;
  messages: LlmMessage[];
  preCompact: () => Promise<boolean>;
  toolContext: RunToolContext;
}

/**
 * Атомарно переводит прогон из `queued` в `running` ДО создания строки ответа ассистента.
 * Возвращает `false`, если прогон уже отменён до перехода в `running`.
 */
export async function claimAndStartRun(input: {
  params: RunParams;
  resolved: ResolvedProvider;
  startedAt: Date;
  repo: AssistantRepository;
  logger: PinoLogger;
}): Promise<boolean> {
  const { params, resolved, startedAt } = input;
  const startPatch = {
    startedAt,
    providerId: resolved.providerId,
    modelId: resolved.modelId,
    continuationOfMessageId: params.continuation?.ofMessageId ?? null,
  };
  if (typeof input.repo.claimQueuedRunToRunning === 'function') {
    const claimed = await input.repo.claimQueuedRunToRunning(params.runId, startPatch);
    if (!claimed) {
      input.logger.info({ runId: params.runId }, 'Прогон уже отменён до перехода в running');
      return false;
    }
  } else {
    await input.repo.updateRun(params.runId, { status: 'running', ...startPatch });
  }
  return true;
}

/**
 * Собирает каталог инструментов, внешние MCP, системный промпт, неавторитетный блокнот памяти,
 * историю диалога, контекст инструментов и функцию pre-run сжатия. Вынесено из `AgentRunnerService` по I5.
 */
export async function prepareRunContext(input: {
  params: RunParams;
  messageId: string;
  resolved: ResolvedProvider;
  active: ActiveRun;
  repo?: AssistantRepository;
  mcp: McpSettingsService;
  memory: AssistantMemoryService;
  compaction: AssistantCompactionService;
  bus: RunBusService;
  executor: ToolExecutorService;
  logger: PinoLogger;
  semanticToolSearch?: ToolSemanticSearchService;
  compactionTimeoutMs: number;
}): Promise<PreparedRunContext> {
  const { params, messageId, resolved, active } = input;
  const excludeConfidential = !resolved.isLocal;
  const catalog = buildCatalog({ permissions: params.permissions, features: params.features });
  const mcpServers = await input.mcp.resolveEnabled().catch((error: unknown) => {
    input.logger.warn({ err: error }, 'MCP servers unavailable');
    return [];
  });
  const externalCatalog = await externalMcpTools(mcpServers, active.controller.signal).catch(
    (error: unknown) => {
      input.logger.warn({ err: error }, 'MCP tools listing failed');
      return { tools: [], digest: [] };
    },
  );
  const toolsAll = [...catalog, ...externalCatalog.tools];
  const fixedToolDefs = fixedCoreTools(toolsAll);
  const fixedToolIds = new Set(fixedToolDefs.map((tool) => tool.id));
  const fixedTools = toLlmTools(fixedToolDefs);
  const discoveredToolIds = new Set<string>();

  const memoryLines = await input.memory.promptLines(params.userId).catch(() => []);
  const memoryMessage = buildMemoryUserMessage(memoryLines);
  const prompt = buildSystemPrompt({
    today: companyToday(new Date(), 'Europe/Minsk'),
    hasHiddenTools: toolsAll.length > fixedToolDefs.length,
    instructions: resolved.instructions,
    external: externalCatalog.tools.length > 0,
    externalCatalog: externalCatalog.digest,
  });
  const windowTokens = resolveContextWindow(resolved.model.contextWindow);
  const thresholdTokens = compactionThresholdTokens(windowTokens);
  const history = await input.compaction.buildHistory(params.sessionId, messageId);
  const currentQuestion =
    history.rows.findLast((row) => row.role === 'user' && row.runId === params.runId) ?? null;
  const sourceRows = history.rows.filter((row) => row.id !== currentQuestion?.id);
  const continuationTail: LlmMessage[] = params.continuation
    ? [{ role: 'user', content: continuationPrompt(params.continuation) }]
    : [];
  const messages: LlmMessage[] = [
    { role: 'system', content: prompt },
    ...(memoryMessage ? [memoryMessage] : []),
    ...history.prior,
    ...continuationTail,
  ];
  const preCompact = (): Promise<boolean> =>
    compactBeforeStep({
      runId: params.runId,
      sessionId: params.sessionId,
      excludeMessageId: messageId,
      sourceRows,
      currentQuestion,
      prompt,
      memoryMessage,
      continuationTail,
      messages,
      resolved,
      active,
      bus: input.bus,
      compaction: input.compaction,
      logger: input.logger,
      timeoutMs: input.compactionTimeoutMs,
    });
  if (estimateMessagesTokens(messages) >= thresholdTokens) {
    await preCompact();
  }

  const initialUserTexts = history.rows
    .filter((row) => row.role === 'user' && row.text)
    .map((row) => row.text);
  // Cross-turn изоляция: учитываем инструменты и сжатый контекст прошлых ходов сессии (fail-closed при сбое БД).
  let pastToolIds: string[] | null = [];
  if (typeof input.repo?.listSessionToolIds === 'function') {
    pastToolIds = await input.repo.listSessionToolIds(params.sessionId).catch(() => null);
  }
  const initialSensitiveRead = pastToolIds === null ? true : pastToolIds.some(isSensitiveFileTool);
  const initialTainted =
    initialSensitiveRead ||
    (pastToolIds !== null && pastToolIds.some(isTaintingReadTool)) ||
    history.checkpoint !== null;
  const toolContext = buildRunToolContext({
    runId: params.runId,
    userId: params.userId,
    authorization: params.authorization,
    screen: params.screen,
    signal: active.controller.signal,
    toolsAll,
    nativeToolIds: fixedToolIds,
    discoveredToolIds,
    semanticToolSearch: input.semanticToolSearch,
    executor: input.executor,
    memory: input.memory,
    logger: input.logger,
    excludeConfidential,
    initialUserTexts,
    initialTainted,
    initialSensitiveRead,
  });

  return {
    toolsAll,
    fixedToolIds,
    fixedTools,
    discoveredToolIds,
    windowTokens,
    thresholdTokens,
    history,
    messages,
    preCompact,
    toolContext,
  };
}

/** Запускает фоновый прогон в чистом слоте `RequestSecurityContext` с сохранением `clientIp` (#2018). */
export function runClean(fn: () => Promise<void>, onError: (error: unknown) => void): void {
  const slot = createEmptySecuritySlot(RequestSecurityContext.current()?.clientIp ?? null);
  RequestSecurityContext.run(slot, () => {
    void fn().catch(onError);
  });
}
