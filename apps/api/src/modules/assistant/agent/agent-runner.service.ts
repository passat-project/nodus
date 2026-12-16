/* eslint-disable nodus-internal/max-lines-warn -- агентный цикл (#893): провайдер → вызовы инструментов → терминальное событие — одна связная машина состояний; разрез по фазам потерял бы порядок и отмену */
import { Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { ASSISTANT_LIMITS, type AssistantNote } from '@nodus/contracts';

import { AssistantActionsService } from '../assistant-actions.service.js';
import { AssistantMemoryService } from '../assistant-memory.service.js';
import { AssistantRepository } from '../assistant.repository.js';
import { McpSettingsService } from '../mcp/mcp-settings.service.js';
import { AiSettingsService } from '../providers/ai-settings.service.js';
import { type LlmMessage, type LlmToolDefinition } from '../providers/llm-provider.port.js';
import { RunBusService } from '../run-bus.service.js';
import { buildCatalog } from '../tools/catalog.js';
import { externalMcpTools } from '../tools/definitions/mcp.tools.js';
import type { ScreenContext } from '../tools/tool-definition.js';
import { toLlmTools } from '../tools/tool-schema.js';
import { ToolExecutorService } from '../tools/tool-executor.service.js';
import { ToolSemanticSearchService } from '../tools/tool-semantic-search.service.js';
import { AssistantCompactionService } from './compaction.service.js';
import { isContextOverflowError } from './compaction.js';
import { compactAfterAnswer, compactBeforeStep } from './run-compaction.js';
import { runLandingStep } from './run-landing.js';
import {
  clearOldToolResults,
  compactionThresholdTokens,
  emergencyClearThresholdTokens,
  estimateMessagesTokens,
  estimateTokens,
  resolveContextWindow,
} from './context-budget.js';
import { addTokens } from './agent-runner.utils.js';
import { RunCompletionNotifier } from './run-completion.js';
import { finalNotes, isNavigationOnlyStep } from './run-notes.js';
import { continuationPrompt, fixedCoreTools } from './run-routing.js';
import { RunLoopGuard, type LandingReason } from './loop-guard.js';
import { streamModelStep } from './model-step.js';
import {
  abortReason,
  createActiveRun,
  failOverloadedRun,
  failRun,
  type ActiveRun,
} from './run-failure.js';
import { buildSystemPrompt, companyToday } from './system-prompt.js';
import { buildRunToolContext, executeToolCallsForRun } from './run-tool-context.js';

export {
  CALL_TOOL_ID,
  SEARCH_TOOL_ID,
  continuationPrompt,
  fixedCoreTools,
  initialActiveToolIds,
} from './run-routing.js';

/** Потолок одновременных прогонов ассистента на процесс API (#1431, защита памяти). */
const MAX_ACTIVE_RUNS = 50;
/** Запас времени до жёсткого таймаута прогона для «мягкой посадки» итогового ответа (#1562). */
const SOFT_LANDING_RESERVE_MS = 25_000;
/** Отдельный потолок cache-safe сжатия после/до ответа (#1489). */
const COMPACTION_TIMEOUT_MS = 60_000;
/** Запасной текст, если модель не сформировала ни ответа, ни содержательных шагов при посадке. */
const LANDING_FALLBACK_TEXT =
  'Исследование остановлено по ограничению шагов или времени, но итоговый ответ не сформирован. Попробуйте уточнить или сузить вопрос.';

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

  /** Идёт ли в сессии сжатие контекста (409 с отдельным текстом, #1489). */
  isCompacting(sessionId: string): boolean {
    for (const run of this.active.values()) {
      if (run.sessionId === sessionId && run.phase === 'compacting') return true;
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
    const active = createActiveRun(params.sessionId, params.userId);
    if (this.active.size >= MAX_ACTIVE_RUNS) {
      return failOverloadedRun(
        this.repo,
        this.bus,
        this.logger,
        params.runId,
        active,
        this.active.size,
      );
    }
    this.active.set(params.runId, active);
    let timer: NodeJS.Timeout | undefined;
    const armTimer = (ms: number): void => {
      clearTimeout(timer);
      timer = setTimeout(
        () => {
          active.reason = 'timeout';
          active.controller.abort();
        },
        Math.max(1, ms),
      );
    };
    armTimer(ASSISTANT_LIMITS.maxRunSeconds * 1_000);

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
      const windowTokens = resolveContextWindow(resolved.model.contextWindow);
      const thresholdTokens = compactionThresholdTokens(windowTokens);
      const history = await this.compaction.buildHistory(params.sessionId, message.id);
      const currentQuestion =
        history.rows.findLast((row) => row.role === 'user' && row.runId === params.runId) ?? null;
      const sourceRows = history.rows.filter((row) => row.id !== currentQuestion?.id);
      const continuationTail: LlmMessage[] = params.continuation
        ? [{ role: 'user', content: continuationPrompt(params.continuation) }]
        : [];
      const messages: LlmMessage[] = [
        { role: 'system', content: prompt },
        ...history.prior,
        ...continuationTail,
      ];
      // Страховочный pre-run путь (#1489): после падения прошлого сжатия или
      // смены модели на меньшее окно сжимаем до первого шага, сохраняя вопрос.
      const preCompact = (): Promise<boolean> =>
        compactBeforeStep({
          runId: params.runId,
          sessionId: params.sessionId,
          excludeMessageId: message.id,
          sourceRows,
          currentQuestion,
          prompt,
          continuationTail,
          messages,
          resolved,
          active,
          bus: this.bus,
          compaction: this.compaction,
          logger: this.logger,
          timeoutMs: COMPACTION_TIMEOUT_MS,
          armTimer,
          remainingMainMs: () =>
            startedAt.getTime() + ASSISTANT_LIMITS.maxRunSeconds * 1_000 - Date.now(),
        });
      if (estimateMessagesTokens(messages) >= thresholdTokens) {
        await preCompact();
      }

      const toolContext = buildRunToolContext({
        runId: params.runId,
        userId: params.userId,
        authorization: params.authorization,
        screen: params.screen,
        signal: active.controller.signal,
        toolsAll,
        nativeToolIds: fixedToolIds,
        discoveredToolIds,
        semanticToolSearch: this.semanticToolSearch,
        executor: this.executor,
        memory: this.memory,
        logger: this.logger,
      });

      let executedSteps = 0;
      const loopGuard = new RunLoopGuard();
      const softDeadlineMs =
        startedAt.getTime() +
        Math.max(10_000, ASSISTANT_LIMITS.maxRunSeconds * 1_000 - SOFT_LANDING_RESERVE_MS);
      let landingReason: LandingReason | null = null;
      let overflowRetried = false;
      let lastStepMessages: LlmMessage[] = messages;
      let lastStepTools: readonly LlmToolDefinition[] = fixedTools;

      for (let step = 1; step <= ASSISTANT_LIMITS.maxSteps; step += 1) {
        if (active.controller.signal.aborted) throw abortReason(active);
        executedSteps = step;
        // Дельты шага: промежуточный текст (перед вызовом инструментов) идёт в
        // поток, но финальным ответом считается текст ПОСЛЕДНЕГО шага — иначе
        // в сообщении склеивались бы ответы всех шагов (дубль, находка живой
        // проверки 17.11.2026).
        text = '';
        lastStepMessages = [...messages];
        lastStepTools = fixedTools;

        let stepOutcome: Awaited<ReturnType<typeof streamModelStep>>;
        try {
          stepOutcome = await streamModelStep({
            runId: params.runId,
            sessionId: params.sessionId,
            resolved,
            messages,
            tools: fixedTools,
            step,
            active,
            logger: this.logger,
            onTextDelta: (delta) => {
              text += delta;
              this.bus.publishDelta(params.runId, 'message.delta', delta);
            },
            onReasoningDelta: (delta) => {
              reasoning += delta;
              this.bus.publishDelta(params.runId, 'reasoning.delta', delta);
            },
            onUsage: (usage) => {
              inputTokens = addTokens(inputTokens, usage.inputTokens);
              outputTokens = addTokens(outputTokens, usage.outputTokens);
              cachedInputTokens = addTokens(cachedInputTokens, usage.cachedInputTokens ?? null);
              if (usage.inputTokens !== null) lastInputTokens = usage.inputTokens;
            },
          });
        } catch (error) {
          if (
            step === 1 &&
            !overflowRetried &&
            !active.controller.signal.aborted &&
            isContextOverflowError(error) &&
            (await preCompact())
          ) {
            overflowRetried = true;
            step -= 1;
            continue;
          }
          throw error;
        }
        const { stepText, calls } = stepOutcome;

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
        const batchResult = await executeToolCallsForRun({
          params,
          messageId: message.id,
          step,
          calls,
          catalog: toolsAll,
          fixedToolIds,
          discoveredToolIds,
          context: toolContext,
          messages,
          loopGuard,
          repo: this.repo,
          bus: this.bus,
          actions: this.actions,
          executor: this.executor,
        });
        // Обычный шаг НЕ мутирует tool_result (KV-cache между шагами, #1489):
        // аварийная пачечная очистка — только у края окна модели.
        if (estimateMessagesTokens(messages) >= emergencyClearThresholdTokens(windowTokens)) {
          const cleared = clearOldToolResults(messages);
          if (cleared > 0) {
            this.logger.info(
              { runId: params.runId, cleared },
              'Emergency old tool results cleared',
            );
          }
        }

        if (batchResult.shouldStopForLoop) {
          landingReason = 'loop';
          break;
        }
        if (step >= ASSISTANT_LIMITS.maxSteps) {
          landingReason = 'max_steps';
          break;
        }
        if (Date.now() >= softDeadlineMs) {
          landingReason = 'time_budget';
          break;
        }
      }

      let landedWithSummary = false;
      if (landingReason !== null) {
        if (active.controller.signal.aborted) throw abortReason(active);
        executedSteps += 1;
        text = '';
        lastStepTools = [];
        const landing = await runLandingStep({
          runId: params.runId,
          sessionId: params.sessionId,
          reason: landingReason,
          executedSteps,
          messages,
          resolved,
          active,
          logger: this.logger,
          onTextDelta: (delta) => {
            text += delta;
            this.bus.publishDelta(params.runId, 'message.delta', delta);
          },
          onReasoningDelta: (delta) => {
            reasoning += delta;
            this.bus.publishDelta(params.runId, 'reasoning.delta', delta);
          },
          onUsage: (usage) => {
            inputTokens = addTokens(inputTokens, usage.inputTokens);
            outputTokens = addTokens(outputTokens, usage.outputTokens);
            cachedInputTokens = addTokens(cachedInputTokens, usage.cachedInputTokens ?? null);
            if (usage.inputTokens !== null) lastInputTokens = usage.inputTokens;
          },
        });
        lastStepMessages = landing.requestMessages;
        if (landing.stepText.trim().length > 0) {
          landedWithSummary = true;
        } else if (!bestText.trim()) {
          text = LANDING_FALLBACK_TEXT;
          this.bus.publishDelta(params.runId, 'message.delta', text);
          landedWithSummary = true;
        }
      }

      const lastStepWins = landedWithSummary || text.trim().length >= bestText.trim().length;
      const finalText = lastStepWins ? text : bestText;
      const answerNotes = finalNotes(notes, lastStepWins ? executedSteps : bestStep);
      const finishedAt = new Date();
      const contextTokens =
        lastInputTokens ?? estimateMessagesTokens(lastStepMessages) + estimateTokens(finalText);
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
      await this.bus.publish(params.runId, 'message.completed', {
        messageId: message.id,
        text: finalText,
        reasoning: reasoning || null,
        notes: answerNotes,
        workMs: finishedAt.getTime() - startedAt.getTime(),
      });
      // Cache-safe сжатие (#1489) — после видимого ответа; без сжатия сохраняем ту же
      // отметку `finishedAt`, что и для `workMs` (#1422, #1622 — без дрейфа в 1 мс).
      const needCompact = contextTokens >= thresholdTokens;
      if (needCompact) {
        await compactAfterAnswer({
          runId: params.runId,
          sessionId: params.sessionId,
          afterMessageId: message.id,
          finalText,
          resolved,
          tools: lastStepTools,
          prefixMessages: lastStepMessages,
          contextRows: history.rows,
          contextTokens,
          active,
          bus: this.bus,
          compaction: this.compaction,
          logger: this.logger,
          timeoutMs: COMPACTION_TIMEOUT_MS,
          armTimer,
        });
      }
      await this.repo.updateRun(params.runId, {
        status: 'completed',
        finishedAt: needCompact ? new Date() : finishedAt,
        inputTokens,
        outputTokens,
        cachedInputTokens,
        contextTokens,
      });
      await this.bus.publish(params.runId, 'run.completed', {
        inputTokens,
        outputTokens,
        cachedInputTokens,
        contextTokens,
      });
    } catch (error) {
      await failRun({
        repo: this.repo,
        bus: this.bus,
        logger: this.logger,
        runId: params.runId,
        active,
        error,
        messageId,
        text: text.trim().length >= bestText.trim().length ? text : bestText,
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
}
