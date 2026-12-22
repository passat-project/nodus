import type { PinoLogger } from 'nestjs-pino';

import type { AssistantActionsService } from '../assistant-actions.service.js';
import type { AssistantMemoryService } from '../assistant-memory.service.js';
import type { AssistantRepository } from '../assistant.repository.js';
import type { LlmMessage, LlmToolCall } from '../providers/llm-provider.port.js';
import { extractHttpUrls, normalizeFetchUrl } from '../tools/definitions/mcp-schema.helper.js';
import type { ToolExecutorService } from '../tools/tool-executor.service.js';
import type {
  AssistantToolDefinition,
  ScreenContext,
  ToolContext,
} from '../tools/tool-definition.js';
import type { ToolSemanticSearchService } from '../tools/tool-semantic-search.service.js';
import { searchTools as lexicalSearchTools } from '../tools/search.js';
import type { RunParams } from './agent-runner.service.js';
import type { RunLoopGuard } from './loop-guard.js';
import { executeToolCallsBatch, type ExecuteToolCallsBatchResult } from './tool-calls-runner.js';

/** Контекст инструментов и батч-исполнение шага, вынесенные из runner (#1489/I5). */
export const MAX_SEMANTIC_SEARCH_PER_RUN = 2;

/** Расширенный контекст прогона с внутренними мутаторами статуса изоляции данных. */
export interface RunToolContext extends ToolContext {
  markTainted: () => void;
  markSensitiveRead: () => void;
}

export function buildRunToolContext(input: {
  runId: string;
  userId: string;
  authorization: string;
  screen: ScreenContext;
  signal: AbortSignal;
  toolsAll: readonly AssistantToolDefinition[];
  nativeToolIds: ReadonlySet<string>;
  discoveredToolIds: Set<string>;
  semanticToolSearch?: ToolSemanticSearchService;
  executor: ToolExecutorService;
  memory: AssistantMemoryService;
  logger: PinoLogger;
  /** Исключать конфиденциальные данные и секретные проекты (облачный провайдер). */
  excludeConfidential?: boolean;
  /** Тексты сообщений пользователя в истории — из них формируется начальный белый список URL. */
  initialUserTexts?: readonly string[];
  /** Начальное состояние `tainted` из прошлых ходов сессии (cross-turn изоляция). */
  initialTainted?: boolean;
  /** Начальное состояние `sensitiveRead` из прошлых ходов сессии (cross-turn блокировка `ext.*`). */
  initialSensitiveRead?: boolean;
}): RunToolContext {
  let semanticCallsUsed = 0;
  let sensitiveRead = input.initialSensitiveRead === true;
  let tainted = sensitiveRead || input.initialTainted === true;
  const allowedFetchUrls = new Set<string>();
  for (const text of input.initialUserTexts ?? []) {
    for (const url of extractHttpUrls(text)) {
      allowedFetchUrls.add(url);
    }
  }
  return {
    authorization: input.authorization,
    screen: input.screen,
    signal: input.signal,
    available: input.toolsAll,
    nativeToolIds: input.nativeToolIds,
    excludeConfidential: input.excludeConfidential ?? false,
    isTainted: () => tainted,
    hasSensitiveRead: () => sensitiveRead,
    markTainted: () => {
      tainted = true;
    },
    markSensitiveRead: () => {
      tainted = true;
      sensitiveRead = true;
    },
    allowedFetchUrls,
    registerAllowedUrls: (urls) => {
      for (const raw of urls) {
        const normalized = normalizeFetchUrl(raw);
        if (normalized) allowedFetchUrls.add(normalized);
      }
    },
    markDiscovered: (ids) => {
      for (const id of ids) input.discoveredToolIds.add(id);
    },
    searchTools: async (query, limit, kind) => {
      const pool = kind ? input.toolsAll.filter((tool) => tool.kind === kind) : [...input.toolsAll];
      if (!input.semanticToolSearch) {
        return lexicalSearchTools(pool, query, limit);
      }
      const startedAt = Date.now();
      const outcome = await input.semanticToolSearch.search(pool, query, limit, input.signal);
      input.logger.info(
        {
          runId: input.runId,
          mode: outcome.mode,
          kind: kind ?? 'all',
          results: outcome.tools.length,
          durationMs: Date.now() - startedAt,
        },
        'Assistant tools.search completed',
      );
      return outcome.tools;
    },
    read: (path) =>
      input.executor.readJson(input.authorization, path, input.signal, input.excludeConfidential),
    callApi: (request) =>
      input.executor.callGet(input.authorization, request, input.signal, input.excludeConfidential),
    semanticSearchBudget: {
      tryConsume: () => {
        if (semanticCallsUsed >= MAX_SEMANTIC_SEARCH_PER_RUN) return false;
        semanticCallsUsed += 1;
        return true;
      },
      remaining: () => Math.max(0, MAX_SEMANTIC_SEARCH_PER_RUN - semanticCallsUsed),
    },
    memory: input.memory.port(input.userId, input.runId),
  };
}

export function executeToolCallsForRun(input: {
  params: RunParams;
  messageId: string;
  step: number;
  calls: readonly LlmToolCall[];
  catalog: readonly AssistantToolDefinition[];
  fixedToolIds: ReadonlySet<string>;
  discoveredToolIds: ReadonlySet<string>;
  context: RunToolContext;
  messages: LlmMessage[];
  loopGuard: RunLoopGuard;
  repo: AssistantRepository;
  bus: Parameters<typeof executeToolCallsBatch>[0]['bus'];
  actions: AssistantActionsService;
  executor: ToolExecutorService;
}): Promise<ExecuteToolCallsBatchResult> {
  return executeToolCallsBatch({
    runId: input.params.runId,
    sessionId: input.params.sessionId,
    userId: input.params.userId,
    authorization: input.params.authorization,
    autoExecute: input.params.autoExecute,
    messageId: input.messageId,
    step: input.step,
    calls: [...input.calls],
    catalog: input.catalog,
    fixedToolIds: input.fixedToolIds,
    discoveredToolIds: input.discoveredToolIds,
    context: input.context,
    messages: input.messages,
    repo: input.repo,
    bus: input.bus,
    actions: input.actions,
    executor: input.executor,
    loopGuard: input.loopGuard,
  });
}
