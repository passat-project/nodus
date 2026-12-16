import { describe, expect, it, vi } from 'vitest';
import type { PinoLogger } from 'nestjs-pino';

import type { AssistantActionsService } from '../assistant-actions.service.js';
import type { AssistantMemoryService } from '../assistant-memory.service.js';
import type { AssistantRepository } from '../assistant.repository.js';
import type { McpSettingsService } from '../mcp/mcp-settings.service.js';
import type { AiSettingsService } from '../providers/ai-settings.service.js';
import type {
  LlmChatRequest,
  LlmProvider,
  LlmStreamEvent,
} from '../providers/llm-provider.port.js';
import type { RunBusService } from '../run-bus.service.js';
import type { ToolExecutorService } from '../tools/tool-executor.service.js';
import type { ToolSemanticSearchService } from '../tools/tool-semantic-search.service.js';
import { AgentRunnerService, CALL_TOOL_ID, SEARCH_TOOL_ID } from './agent-runner.service.js';
import type { AssistantCompactionService } from './compaction.service.js';
import type { RunCompletionNotifier } from './run-completion.js';

const TASK_ID = '6b1e2a3c-4d5f-4a6b-8c7d-9e0f1a2b3c4d';

/**
 * Интеграционный юнит-тест главного инварианта #1386 (KV-cache + Progressive Tool Discovery):
 * в многошаговом прогоне `tools.search → tools.call (read + write) → финальный ответ`:
 * 1. Top-level массив `tools[]` и `messages[0]` (system prompt) побайтово неизменны на ВСЕХ шагах;
 * 2. В `streamChat` передаётся стабильный `sessionId` для sticky routing;
 * 3. `tools.call` на `write`-инструмент создаёт карточку через `AssistantActionsService.propose`;
 * 4. `tools.call` на `read`-инструмент записывает в `assistant_tool_calls`/SSE реальный `toolId` и `title`;
 * 5. `cachedInputTokens` суммируется, сохраняется в `updateRun` и публикуется в `run.completed`.
 */
describe('AgentRunnerService: сохранение KV-cache при tools.search → tools.call (#1386)', () => {
  it('держит tools[] и messages[0] побайтово неизменными и разворачивает tools.call в реальные действия', async () => {
    const snapshots: { toolsJson: string; systemPrompt: string; sessionId?: string }[] = [];
    let step = 0;

    const llmProvider: LlmProvider = {
      listModels: vi.fn(async () => []),
      streamChat: async function* (request: LlmChatRequest): AsyncIterable<LlmStreamEvent> {
        step += 1;
        snapshots.push({
          toolsJson: JSON.stringify(request.tools),
          systemPrompt: request.messages[0]?.role === 'system' ? request.messages[0].content : '',
          sessionId: request.sessionId,
        });

        if (step === 1) {
          // Шаг 1: агент ищет инструмент списания времени и истории задачи.
          yield {
            type: 'tool_call',
            call: {
              id: 'call_search_1',
              type: 'function',
              function: {
                name: SEARCH_TOOL_ID,
                arguments: JSON.stringify({ query: 'списать время на задачу', limit: 3 }),
              },
            },
          };
          yield { type: 'usage', inputTokens: 4000, outputTokens: 40, cachedInputTokens: 0 };
          yield { type: 'done', finishReason: 'tool_calls' };
          return;
        }

        if (step === 2) {
          // Шаг 2: агент вызывает write-инструмент tasks.log_time и read-инструмент tasks.history через tools.call.
          yield {
            type: 'tool_call',
            call: {
              id: 'call_write_1',
              type: 'function',
              function: {
                name: CALL_TOOL_ID,
                arguments: JSON.stringify({
                  toolId: 'tasks.log_time',
                  arguments: { taskId: TASK_ID, minutes: '120', date: '2026-12-10' },
                }),
              },
            },
          };
          yield {
            type: 'tool_call',
            call: {
              id: 'call_read_1',
              type: 'function',
              function: {
                name: CALL_TOOL_ID,
                arguments: JSON.stringify({
                  toolId: 'tasks.history',
                  arguments: { id: TASK_ID },
                }),
              },
            },
          };
          yield { type: 'usage', inputTokens: 4600, outputTokens: 80, cachedInputTokens: 3950 };
          yield { type: 'done', finishReason: 'tool_calls' };
          return;
        }

        // Шаг 3: финальный ответ.
        yield { type: 'text.delta', text: 'Карточка на списание 2 часов подготовлена.' };
        yield { type: 'usage', inputTokens: 5100, outputTokens: 30, cachedInputTokens: 4550 };
        yield { type: 'done', finishReason: 'stop' };
      },
    };

    const repo = {
      createMessage: vi.fn(async () => ({ id: 'msg-1' })),
      updateRun: vi.fn(async () => undefined),
      listAllMessages: vi.fn(async () => [
        {
          id: 'u-1',
          sessionId: 'sess-1',
          runId: null,
          role: 'user',
          text: 'Спиши 2 часа на задачу',
          reasoning: null,
          errorCode: null,
          createdAt: new Date(),
          runStatus: null,
          runStartedAt: null,
          runFinishedAt: null,
          notes: [],
          toolCalls: [],
          actions: [],
          actionBatch: null,
        },
      ]),
      createToolCall: vi.fn(async () => 'tc-1'),
      finishToolCall: vi.fn(async () => undefined),
      finishMessage: vi.fn(async () => undefined),
    };
    const settings = {
      resolveForRun: vi.fn(async () => ({
        providerId: 'prov-1',
        providerName: 'OpenRouter',
        modelId: 'deepseek/deepseek-v4.1-flash',
        model: { id: 'deepseek/deepseek-v4.1-flash', tools: true, vision: false, enabled: true },
        instructions: 'Правило компании.',
        provider: llmProvider,
      })),
    };
    const mcp = { resolveEnabled: vi.fn(async () => []) };
    const executor = {
      execute: vi.fn(
        async (
          tool: { id: string; handler?: (i: unknown, c: unknown) => Promise<{ text: string }> },
          input: unknown,
          ctx: unknown,
        ) => {
          if (tool.handler) {
            const res = await tool.handler(input, ctx);
            return { ok: true as const, text: res.text };
          }
          return { ok: true as const, text: `История для ${tool.id}` };
        },
      ),
      readJson: vi.fn(async () => null),
      callGet: vi.fn(async () => ({ ok: true as const, data: {} })),
    };
    const actions = {
      propose: vi.fn(async () => ({ text: 'Карточка подготовлена (ждёт подтверждения)' })),
    };
    const memory = {
      promptLines: vi.fn(async () => []),
      port: vi.fn(() => ({
        save: vi.fn(),
        list: vi.fn(async () => []),
        forget: vi.fn(async () => false),
      })),
    };
    const compaction = {
      buildHistory: vi.fn(async () => ({
        prior: [{ role: 'user' as const, content: 'Спиши 2 часа на задачу' }],
        rows: [],
        checkpoint: null,
      })),
      compactAfterRun: vi.fn(),
      compactBeforeRun: vi.fn(),
    };
    const bus = {
      open: vi.fn(async () => undefined),
      publish: vi.fn(async () => undefined),
      publishDelta: vi.fn(),
      close: vi.fn(),
    };
    const completion = { notify: vi.fn() };
    const logger = {
      setContext: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
    const semanticSearch = {
      search: vi.fn(async (available: readonly { id: string }[]) => ({
        tools: available.filter((t) => t.id === 'tasks.log_time' || t.id === 'tasks.history'),
        mode: 'hybrid' as const,
      })),
    };

    const runner = new AgentRunnerService(
      repo as unknown as AssistantRepository,
      settings as unknown as AiSettingsService,
      mcp as unknown as McpSettingsService,
      executor as unknown as ToolExecutorService,
      actions as unknown as AssistantActionsService,
      memory as unknown as AssistantMemoryService,
      compaction as unknown as AssistantCompactionService,
      bus as unknown as RunBusService,
      completion as unknown as RunCompletionNotifier,
      logger as unknown as PinoLogger,
      semanticSearch as unknown as ToolSemanticSearchService,
    );

    // Вызываем приватный execute через публичный start + ждём закрытия шины.
    await (runner as unknown as { execute: (p: unknown) => Promise<void> }).execute({
      runId: 'run-1',
      sessionId: 'sess-1',
      userId: 'user-1',
      authorization: 'Bearer tok',
      permissions: ['assistant.use', 'directory.read', 'task.create'],
      features: ['tasks', 'projects', 'correspondence', 'chat', 'kb', 'assistant'],
      screen: { moduleId: 'tasks', cardKind: null, cardId: null },
      autoExecute: false,
    });

    // 1. Все 3 шага отработали с ПОБАЙТОВО одинаковыми tools[] и system prompt + стабильным sessionId!
    expect(snapshots).toHaveLength(3);
    expect(snapshots[1]!.toolsJson).toBe(snapshots[0]!.toolsJson);
    expect(snapshots[2]!.toolsJson).toBe(snapshots[0]!.toolsJson);
    expect(snapshots[1]!.systemPrompt).toBe(snapshots[0]!.systemPrompt);
    expect(snapshots[2]!.systemPrompt).toBe(snapshots[0]!.systemPrompt);
    expect(snapshots.map((s) => s.sessionId)).toEqual(['sess-1', 'sess-1', 'sess-1']);

    // 2. В фиксированном tools[] нет write-инструментов (tasks.log_time не добавлялся в tools[]!).
    expect(snapshots[0]!.toolsJson).not.toContain('"tasks.log_time"');
    expect(snapshots[0]!.toolsJson).toContain('"tools.search"');
    expect(snapshots[0]!.toolsJson).toContain('"tools.call"');

    // 3. write-инструмент через tools.call ушёл в AssistantActionsService.propose с нормализованными args!
    expect(actions.propose).toHaveBeenCalledTimes(1);
    expect(actions.propose).toHaveBeenCalledWith(
      expect.objectContaining({
        tool: expect.objectContaining({ id: 'tasks.log_time', kind: 'write' }),
        rawInput: expect.objectContaining({ taskId: TASK_ID, minutes: 120, date: '2026-12-10' }),
      }),
    );

    // 4. read-инструмент tasks.history через tools.call записан под СВОИМ id и названием (не tools.call!).
    expect(repo.createToolCall).toHaveBeenCalledWith(
      expect.objectContaining({
        toolId: 'tasks.history',
        title: 'Задачи: история',
      }),
    );

    // 5. cachedInputTokens (0 + 3950 + 4550 = 8500) сохранён в БД и опубликован в run.completed.
    expect(repo.updateRun).toHaveBeenCalledWith(
      'run-1',
      expect.objectContaining({
        status: 'completed',
        inputTokens: 13_700,
        outputTokens: 150,
        cachedInputTokens: 8_500,
        contextTokens: 5_100,
      }),
    );
    expect(bus.publish).toHaveBeenCalledWith(
      'run-1',
      'run.completed',
      expect.objectContaining({
        inputTokens: 13_700,
        outputTokens: 150,
        cachedInputTokens: 8_500,
        contextTokens: 5_100,
      }),
    );
  });
});
