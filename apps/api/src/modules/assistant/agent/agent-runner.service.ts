/* eslint-disable nodus-internal/max-lines-warn -- агентный цикл (#893): провайдер → вызовы инструментов → терминальное событие — одна связная машина состояний; разрез по фазам потерял бы порядок и отмену */
import { Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { ASSISTANT_LIMITS, type AssistantNote } from '@nodus/contracts';

import { AssistantActionsService } from '../assistant-actions.service.js';
import { AssistantMemoryService } from '../assistant-memory.service.js';
import { AssistantRepository } from '../assistant.repository.js';
import { McpSettingsService } from '../mcp/mcp-settings.service.js';
import { AiSettingsService } from '../providers/ai-settings.service.js';
import {
  LlmProviderError,
  type LlmMessage,
  type LlmStreamEvent,
  type LlmToolCall,
} from '../providers/llm-provider.port.js';
import { RunBusService } from '../run-bus.service.js';
import { buildCatalog } from '../tools/catalog.js';
import { externalMcpTools } from '../tools/definitions/mcp.tools.js';
import { searchTools as lexicalSearchTools } from '../tools/search.js';
import type {
  AssistantToolDefinition,
  ScreenContext,
  ToolContext,
} from '../tools/tool-definition.js';
import { toLlmTools } from '../tools/tool-schema.js';
import { ToolExecutorService } from '../tools/tool-executor.service.js';
import { ToolSemanticSearchService } from '../tools/tool-semantic-search.service.js';
import { toLlmHistory } from './history.js';
import { AssistantCompactionService } from './compaction.service.js';
import { clearOldToolResults, estimateMessagesTokens } from './context-budget.js';
import { PROVIDER_RETRY_DELAYS_MS, addTokens, describeCause } from './agent-runner.utils.js';
import { RunCompletionNotifier } from './run-completion.js';
import { finalNotes, isNavigationOnlyStep } from './run-notes.js';
import { continuationPrompt, fixedCoreTools } from './run-routing.js';
import { abortReason, AssistantRunError, failRun, type ActiveRun } from './run-failure.js';
import { buildSystemPrompt, companyToday } from './system-prompt.js';
import { executeToolCallsBatch } from './tool-calls-runner.js';

export {
  CALL_TOOL_ID,
  SEARCH_TOOL_ID,
  continuationPrompt,
  fixedCoreTools,
  initialActiveToolIds,
} from './run-routing.js';

/** Лимит вызовов умного поиска (`mode: 'semantic'`) за один прогон (#1209, защита GPU). */
const MAX_SEMANTIC_SEARCH_PER_RUN = 2;
/** Потолок одновременных прогонов ассистента на процесс API (#1431, защита памяти). */
const MAX_ACTIVE_RUNS = 50;

/** Параметры прогона: всё, что нужно циклу, передаётся явно. */
export interface RunParams {
  runId: string;
  sessionId: string;
  userId: string;
  /** `Bearer …` сотрудника — живёт только в памяти прогона (не в БД). */
  authorization: string;
  permissions: readonly string[];
  features: readonly string[];
  screen: ScreenContext;
  /** Байпас подтверждений (ADR-0048): действия исполняются сразу. */
  autoExecute: boolean;
  /** Прогон-продолжение после решений по карточкам (#916). */
  continuation?: {
    /** Сообщение ассистента, чья пачка карточек решилась. */
    ofMessageId: string;
    /** Сколько карточек пачки ещё ждёт решения («Продолжить сейчас»). */
    pendingCards: number;
  };
}

/**
 * Агентный цикл прогона (ADR-0043 п. 6): системный промпт → вызов модели →
 * вызовы инструментов от имени сотрудника → повтор до финального текста.
 *
 * Предохранители (квот нет — решение владельца): `maxSteps`, `maxRunSeconds`,
 * лимит результата инструмента и истории. Отмена и таймаут ведут к
 * сохранению ЧАСТИЧНОГО текста: сотрудник не теряет уже прочитанное.
 *
 * Размышления модели (`reasoning`) собираются отдельным каналом и
 * сохраняются в сообщении: интерфейс показывает их под шевроном.
 */
@Injectable()
export class AgentRunnerService {
  private readonly active = new Map<string, ActiveRun>();

  constructor(
    private readonly repo: AssistantRepository,
    private readonly settings: AiSettingsService,
    private readonly mcp: McpSettingsService,
    private readonly executor: ToolExecutorService,
    private readonly actions: AssistantActionsService,
    private readonly memory: AssistantMemoryService,
    private readonly compaction: AssistantCompactionService,
    private readonly bus: RunBusService,
    private readonly completion: RunCompletionNotifier,
    private readonly logger: PinoLogger,
    @Optional() private readonly semanticToolSearch?: ToolSemanticSearchService,
  ) {
    this.logger.setContext(AgentRunnerService.name);
  }

  /** Запуск без ожидания: HTTP-ответ уже ушёл (202), результат — в SSE. */
  start(params: RunParams): void {
    void this.execute(params).catch((error: unknown) => {
      this.logger.error({ err: error, runId: params.runId }, 'Agent run crashed');
    });
  }

  isActive(runId: string): boolean {
    return this.active.has(runId);
  }

  /** Есть ли в сессии идущий прогон (два прогона одной сессии — конфликт). */
  isSessionActive(sessionId: string): boolean {
    for (const run of this.active.values()) {
      if (run.sessionId === sessionId) return true;
    }
    return false;
  }

  /** Отмена сотрудником: откладываем причину, чтобы отличить от таймаута. */
  cancel(runId: string): boolean {
    const run = this.active.get(runId);
    if (!run) return false;
    run.reason = 'user';
    run.controller.abort();
    return true;
  }

  /** Немедленно прерывает все активные прогоны, SSE и внешние MCP пользователя (SEC-16). */
  cancelByUser(userId: string): number {
    let cancelled = 0;
    for (const run of this.active.values()) {
      if (run.userId !== userId) continue;
      run.reason = 'user';
      run.controller.abort();
      cancelled += 1;
    }
    return cancelled;
  }

  private async execute(params: RunParams): Promise<void> {
    const active: ActiveRun = {
      controller: new AbortController(),
      reason: null,
      sessionId: params.sessionId,
      userId: params.userId,
    };
    if (this.active.size >= MAX_ACTIVE_RUNS) {
      this.logger.warn(
        { runId: params.runId, activeCount: this.active.size },
        'Превышен потолок одновременных прогонов ассистента',
      );
      await failRun({
        repo: this.repo,
        bus: this.bus,
        logger: this.logger,
        runId: params.runId,
        active,
        error: new AssistantRunError(
          'overload',
          'Слишком много одновременных запросов к ассистенту, повторите попытку чуть позже',
          true,
        ),
        messageId: null,
        text: '',
        reasoning: '',
        inputTokens: null,
        outputTokens: null,
      });
      return;
    }
    this.active.set(params.runId, active);
    const timer = setTimeout(() => {
      active.reason = 'timeout';
      active.controller.abort();
    }, ASSISTANT_LIMITS.maxRunSeconds * 1_000);

    let messageId: string | null = null;
    let text = '';
    /**
     * Лучший текст шага: модели перемежают ответ вызовами инструментов
     * («…ответ… → ui.open_entity → „Карточка готова“»). Финальным ответом
     * считается САМЫЙ СОДЕРЖАТЕЛЬНЫЙ блок (по длине), а не последний: иначе
     * короткая служебная фраза последнего шага затирала ответ (находка живой
     * проверки 17.11.2026). Склейка всех шагов давала дубли ответов.
     */
    let bestText = '';
    let bestStep = 0;
    /** Реплики перед вызовами шагов — ход работы, не ответ (#1422). */
    const notes: AssistantNote[] = [];
    let reasoning = '';
    /** Старт прогона для длительности хода работы при сбое/отмене (#1422). */
    let runStartedAt: Date | null = null;
    let inputTokens: number | null = null;
    let outputTokens: number | null = null;
    let cachedInputTokens: number | null = null;
    /**
     * Заполнение контекста — токены ПОСЛЕДНЕГО запроса, не сумма по шагам:
     * сумма отражает оплату, а не размер окна (#943). Нужна для индикатора
     * и порога сжатия истории.
     */
    let lastInputTokens: number | null = null;

    try {
      await this.bus.open(params.runId);
      const message = await this.repo.createMessage({
        sessionId: params.sessionId,
        runId: params.runId,
        role: 'assistant',
      });
      messageId = message.id;

      const resolved = await this.settings.resolveForRun();
      const startedAt = new Date();
      runStartedAt = startedAt;
      await this.repo.updateRun(params.runId, {
        status: 'running',
        startedAt,
        providerId: resolved.providerId,
        modelId: resolved.modelId,
        continuationOfMessageId: params.continuation?.ofMessageId ?? null,
      });
      await this.bus.publish(params.runId, 'run.started', {
        messageId: message.id,
        model: resolved.modelId,
      });

      const history = await this.repo.recentMessages(
        params.sessionId,
        ASSISTANT_LIMITS.maxHistoryMessages,
      );
      // Сжатая память сессии (#943): сегменты старых ответов + несжатые
      // ранние вопросы. Дальше идут последние сообщения — всегда дословно.
      const historyPrefix = await this.compaction.historyPrefix(
        params.sessionId,
        history[0] ?? null,
      );
      const priorMessages = [
        ...historyPrefix,
        ...toLlmHistory(history.filter((row) => row.id !== message.id)),
      ];
      const catalog = buildCatalog({ permissions: params.permissions, features: params.features });
      // Внешние MCP-инструменты (ADR-0047): ВСЕ включённые серверы равнозначны
      // (поиск, Blender, GitHub — что угодно). Список инструментов сервера
      // читается на старте прогона; недоступный сервер пропускается и не валит
      // прогон. Ошибка реестра — работаем только по порталу.
      const mcpServers = await this.mcp.resolveEnabled().catch((error: unknown) => {
        this.logger.warn({ err: error }, 'MCP servers unavailable');
        return [];
      });
      const externalCatalog = await externalMcpTools(mcpServers).catch((error: unknown) => {
        this.logger.warn({ err: error }, 'MCP tools listing failed');
        return { tools: [], digest: [] };
      });
      const toolsAll = [...catalog, ...externalCatalog.tools];
      // Фиксированное read-only/search ядро + `tools.search` + `tools.call` (#1386):
      // вычисляется ОДИН РАЗ и остаётся побайтово неизменным на всех шагах прогона,
      // сохраняя KV-cache провайдера (DeepSeek, OpenRouter, OpenAI, Anthropic).
      const fixedToolDefs = fixedCoreTools(toolsAll);
      const fixedToolIds = new Set(fixedToolDefs.map((tool) => tool.id));
      const fixedTools = toLlmTools(fixedToolDefs);
      const discoveredToolIds = new Set<string>();

      // Личный блокнот сотрудника (#900): подставляется в динамический хвост
      // системного промпта как факты о нём (не инструкции).
      const memoryLines = await this.memory.promptLines(params.userId).catch(() => []);
      const prompt = buildSystemPrompt({
        today: companyToday(new Date(), 'Europe/Minsk'),
        hasHiddenTools: toolsAll.length > fixedToolDefs.length,
        instructions: resolved.instructions,
        external: externalCatalog.tools.length > 0,
        externalCatalog: externalCatalog.digest,
        memories: memoryLines,
      });
      const messages: LlmMessage[] = [{ role: 'system', content: prompt }, ...priorMessages];
      if (params.continuation) {
        // Продолжение — не новый вопрос сотрудника: служебное уведомление
        // в хвосте истории не трогает закэшированный префикс `system prompt`.
        messages.push({ role: 'user', content: continuationPrompt(params.continuation) });
      }

      let semanticCallsUsed = 0;
      const toolContext: ToolContext = {
        authorization: params.authorization,
        screen: params.screen,
        signal: active.controller.signal,
        available: toolsAll,
        nativeToolIds: fixedToolIds,
        markDiscovered: (ids) => {
          for (const id of ids) discoveredToolIds.add(id);
        },
        searchTools: async (query, limit, kind) => {
          const pool = kind ? toolsAll.filter((tool) => tool.kind === kind) : toolsAll;
          if (!this.semanticToolSearch) {
            return lexicalSearchTools(pool, query, limit);
          }
          const startedAt = Date.now();
          const outcome = await this.semanticToolSearch.search(
            pool,
            query,
            limit,
            active.controller.signal,
          );
          this.logger.info(
            {
              runId: params.runId,
              mode: outcome.mode,
              kind: kind ?? 'all',
              results: outcome.tools.length,
              durationMs: Date.now() - startedAt,
            },
            'Assistant tools.search completed',
          );
          return outcome.tools;
        },
        // Имена вместо id в карточке действия: сотруднику показывается
        // «исполнитель Иванов», а не uuid из аргументов модели.
        read: (path) =>
          this.executor.readJson(params.authorization, path, active.controller.signal),
        callApi: (request) =>
          this.executor.callGet(params.authorization, request, active.controller.signal),
        semanticSearchBudget: {
          tryConsume: () => {
            if (semanticCallsUsed >= MAX_SEMANTIC_SEARCH_PER_RUN) return false;
            semanticCallsUsed += 1;
            return true;
          },
          remaining: () => Math.max(0, MAX_SEMANTIC_SEARCH_PER_RUN - semanticCallsUsed),
        },
        memory: this.memory.port(params.userId, params.runId),
      };

      let executedSteps = 0;
      for (let step = 1; ; step += 1) {
        if (step > ASSISTANT_LIMITS.maxSteps) {
          throw new AssistantRunError('max_steps', 'Превышен максимум шагов прогона', true);
        }
        if (active.controller.signal.aborted) throw abortReason(active);
        executedSteps = step;

        const calls: LlmToolCall[] = [];
        let stepText = '';
        let stepInputTokens: number | null = null;
        let stepCachedTokens: number | null = null;
        // Дельты шага: промежуточный текст (перед вызовом инструментов) идёт в
        // поток, но финальным ответом считается текст ПОСЛЕДНЕГО шага — иначе
        // в сообщении склеивались бы ответы всех шагов (дубль, находка живой
        // проверки 17.11.2026).
        text = '';

        // Транзиентный сбой сети/провайдера до первого события — один
        // повтор: соединение с внешним API рвётся (keep-alive закрыт,
        // 502 на входе), а ответ ещё не начат, дублей не будет.
        let received = false;
        const stream = this.streamWithRetry(
          resolved,
          {
            model: resolved.modelId,
            messages,
            tools: fixedTools,
            sessionId: params.sessionId,
            extra: resolved.model.extra,
          },
          active,
          () => received,
          () => {
            received = true;
          },
        );
        for await (const event of stream) {
          // Отмена проверяется на каждом событии, а не только силами
          // провайдера: «Стоп» обязан остановить и медленный поток.
          if (active.controller.signal.aborted) throw abortReason(active);
          received = true;
          if (event.type === 'text.delta') {
            text += event.text;
            stepText += event.text;
            this.bus.publishDelta(params.runId, 'message.delta', event.text);
          } else if (event.type === 'reasoning.delta') {
            reasoning += event.text;
            this.bus.publishDelta(params.runId, 'reasoning.delta', event.text);
          } else if (event.type === 'tool_call') {
            calls.push(event.call);
          } else if (event.type === 'usage') {
            inputTokens = addTokens(inputTokens, event.inputTokens);
            outputTokens = addTokens(outputTokens, event.outputTokens);
            cachedInputTokens = addTokens(cachedInputTokens, event.cachedInputTokens ?? null);
            stepInputTokens = addTokens(stepInputTokens, event.inputTokens);
            stepCachedTokens = addTokens(stepCachedTokens, event.cachedInputTokens ?? null);
            if (event.inputTokens !== null) lastInputTokens = event.inputTokens;
          }
        }
        if (stepInputTokens !== null) {
          const stepCacheHitPct =
            stepInputTokens > 0 && stepCachedTokens !== null
              ? Math.round((stepCachedTokens / stepInputTokens) * 1000) / 10
              : null;
          this.logger.info(
            {
              runId: params.runId,
              sessionId: params.sessionId,
              step,
              model: resolved.modelId,
              inputTokens: stepInputTokens,
              cachedInputTokens: stepCachedTokens,
              cacheHitPct: stepCacheHitPct,
              toolCalls: calls.length,
            },
            'Assistant LLM step completed',
          );
        }

        if (stepText.trim().length > bestText.trim().length) {
          bestText = stepText;
          bestStep = step;
        }
        if (calls.length === 0) break;

        // Шаг закончился вызовами: его текст — реплика хода работы, а не ответ
        // (#1422). Событие уходит ДО строк вызовов — лента переносит напечатанное
        // из пузыря в ход работы, и вызовы встают под репликой, а не над ней.
        const noteText = stepText.trim();
        if (noteText && !isNavigationOnlyStep(calls, toolsAll, fixedToolIds, discoveredToolIds)) {
          const note: AssistantNote = { step, text: noteText };
          notes.push(note);
          await this.repo.saveMessageNotes(message.id, notes);
          await this.bus.publish(params.runId, 'message.note', { ...note });
        }

        // Модель попросила действия: её сообщение с tool_calls — в историю.
        messages.push({
          role: 'assistant',
          content: stepText.trim() ? stepText : null,
          tool_calls: calls,
        });
        await this.runToolCalls(
          params,
          message.id,
          step,
          calls,
          toolsAll,
          fixedToolIds,
          discoveredToolIds,
          toolContext,
          messages,
        );
        // Старые результаты инструментов — главный источник шума в прогоне:
        // чистим, сохраняя последние и валидность пар tool_calls/tool (#943).
        const cleared = clearOldToolResults(messages);
        if (cleared > 0) {
          this.logger.info({ runId: params.runId, cleared }, 'Old tool results cleared');
        }
      }

      const lastStepWins = text.trim().length >= bestText.trim().length;
      const finalText = lastStepWins ? text : bestText;
      const answerNotes = finalNotes(notes, lastStepWins ? executedSteps : bestStep);
      const finishedAt = new Date();
      const contextTokens = lastInputTokens ?? estimateMessagesTokens(messages);
      const cacheHitPct =
        inputTokens && inputTokens > 0 && cachedInputTokens !== null
          ? Math.round((cachedInputTokens / inputTokens) * 1000) / 10
          : null;
      this.logger.info(
        {
          runId: params.runId,
          sessionId: params.sessionId,
          model: resolved.modelId,
          steps: executedSteps,
          inputTokens,
          cachedInputTokens,
          cacheHitPct,
          outputTokens,
          contextTokens,
        },
        'Assistant run usage summary',
      );
      await this.repo.finishMessage(message.id, {
        text: finalText,
        reasoning: reasoning || null,
        errorCode: null,
        notes: answerNotes,
      });
      await this.repo.updateRun(params.runId, {
        status: 'completed',
        finishedAt,
        inputTokens,
        outputTokens,
        cachedInputTokens,
        contextTokens,
      });
      await this.bus.publish(params.runId, 'message.completed', {
        messageId: message.id,
        text: finalText,
        reasoning: reasoning || null,
        notes: answerNotes,
        workMs: finishedAt.getTime() - startedAt.getTime(),
      });
      await this.bus.publish(params.runId, 'run.completed', {
        inputTokens,
        outputTokens,
        cachedInputTokens,
        contextTokens,
      });
      // Сжатие — после ответа: сотрудник не ждёт модель-суммаризатор.
      this.compaction.scheduleAfterRun(params.sessionId, contextTokens);
    } catch (error) {
      await failRun({
        repo: this.repo,
        bus: this.bus,
        logger: this.logger,
        runId: params.runId,
        active,
        error,
        messageId,
        text,
        reasoning,
        inputTokens,
        outputTokens,
        startedAt: runStartedAt,
      });
    } finally {
      clearTimeout(timer);
      this.active.delete(params.runId);
      this.bus.close(params.runId);
      // Сессия свободна: отложенное продолжение пачки (#916) может стартовать.
      this.completion.notify(params.sessionId);
    }
  }

  /**
   * Поток провайдера с повторами, пока шаг не начал печатать (текст не
   * начат — повтор безопасен): сетевой сбой OpenRouter/Cloudflare на живых
   * прогонах встречался в ~30% попыток, и мгновенный повтор попадал в то же
   * окно. Пауза между попытками — экспоненциальная, отмена и таймаут прогона
   * прерывают ожидание.
   */
  private async *streamWithRetry(
    resolved: {
      provider: { streamChat: (request: never) => AsyncIterable<LlmStreamEvent> };
      modelId: string;
    },
    request: Record<string, unknown>,
    active: ActiveRun,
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
        this.logger.warn(
          { err: error, cause: describeCause(error), attempt },
          'Provider step failed before first event, retrying',
        );
        await new Promise((resolve) => setTimeout(resolve, delay));
        if (active.controller.signal.aborted) throw abortReason(active);
      }
    }
  }

  /** Делегирует исполнение пачки вызовов инструментов модуля `executeToolCallsBatch`. */
  private async runToolCalls(
    params: RunParams,
    messageId: string,
    step: number,
    calls: readonly LlmToolCall[],
    catalog: readonly AssistantToolDefinition[],
    fixedToolIds: ReadonlySet<string>,
    discoveredToolIds: ReadonlySet<string>,
    context: ToolContext,
    messages: LlmMessage[],
  ): Promise<void> {
    await executeToolCallsBatch({
      runId: params.runId,
      sessionId: params.sessionId,
      userId: params.userId,
      authorization: params.authorization,
      autoExecute: params.autoExecute,
      messageId,
      step,
      calls,
      catalog,
      fixedToolIds,
      discoveredToolIds,
      context,
      messages,
      repo: this.repo,
      bus: this.bus,
      actions: this.actions,
      executor: this.executor,
    });
  }
}
