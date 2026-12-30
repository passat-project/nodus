import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import type { AssistantActionsService } from '../assistant-actions.service.js';
import type { AssistantRepository } from '../assistant.repository.js';
import type { LlmMessage } from '../providers/llm-provider.port.js';
import type { RunBusService } from '../run-bus.service.js';
import type { AssistantToolDefinition } from '../tools/tool-definition.js';
import type { ToolExecutorService } from '../tools/tool-executor.service.js';
import { RunLoopGuard } from './loop-guard.js';
import { buildRunToolContext } from './run-tool-context.js';
import { executeToolCallsBatch, MAX_TOOL_CALLS_PER_STEP } from './tool-calls-runner.js';
import {
  isTaintingReadTool,
  PRIVATE_PREVIEW_TOOLS,
  redactPrivateToolMessages,
} from './tool-privacy.policy.js';

/** Тесты политики изоляции приватных данных, taint-контроля и лимитов шага ассистента. */
describe('tool-privacy.policy & executeToolCallsBatch', () => {
  it('redactPrivateToolMessages скрывает содержимое files.* и приватных инструментов при сжатии', () => {
    const messages: LlmMessage[] = [
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'c1',
            type: 'function',
            function: { name: 'files.extract_text', arguments: '{"fileId":"f1"}' },
          },
          {
            id: 'c2',
            type: 'function',
            function: {
              name: 'tools.call',
              arguments: JSON.stringify({ toolId: 'letters.get', arguments: { id: 'l1' } }),
            },
          },
          {
            id: 'c3',
            type: 'function',
            function: { name: 'me.get', arguments: '{}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'c1', content: 'СЕКРЕТНЫЙ ТЕКСТ PDF НА 14000 ЗНАКОВ' },
      { role: 'tool', tool_call_id: 'c2', content: 'СОДЕРЖИМОЕ ПИСЬМА' },
      { role: 'tool', tool_call_id: 'c3', content: 'Иванов Иван' },
    ];

    const redacted = redactPrivateToolMessages(messages);
    expect(redacted[1]?.content).not.toContain('СЕКРЕТНЫЙ ТЕКСТ PDF');
    expect(redacted[2]?.content).not.toContain('СОДЕРЖИМОЕ ПИСЬМА');
    expect(redacted[3]?.content).toBe('Иванов Иван');

    // Пробелы вокруг toolId в tools.call тоже нормализуются, а counterparties.* включены в политику.
    const withSpaces = redactPrivateToolMessages([
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'c4',
            type: 'function',
            function: { name: 'tools.call', arguments: '{"toolId":" files.extract_text "}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'c4', content: 'ЧУВСТВИТЕЛЬНЫЙ ТЕКСТ' },
    ]);
    expect(withSpaces[1]?.content).not.toContain('ЧУВСТВИТЕЛЬНЫЙ ТЕКСТ');
    expect(isTaintingReadTool('counterparties.get')).toBe(true);
    expect(PRIVATE_PREVIEW_TOOLS.has('counterparties.get')).toBe(true);
    expect(PRIVATE_PREVIEW_TOOLS.has('counterparties.list')).toBe(true);
    expect(PRIVATE_PREVIEW_TOOLS.has('tasks.time_summary')).toBe(true);
    expect(isTaintingReadTool('tasks.time_summary')).toBe(true);
    expect(PRIVATE_PREVIEW_TOOLS.has('chat.members')).toBe(true);
    expect(PRIVATE_PREVIEW_TOOLS.has('directory.get_user')).toBe(true);
    expect(PRIVATE_PREVIEW_TOOLS.has('directory.find_users')).toBe(true);
    expect(PRIVATE_PREVIEW_TOOLS.has('directory.birthdays')).toBe(true);
    expect(isTaintingReadTool('directory.get_user')).toBe(true);
    expect(isTaintingReadTool('directory.birthdays')).toBe(true);
  });

  it('одношаговый пакет [files.extract_text, ext.*, memory.save] блокирует ext.* и требует подтверждения memory.save', async () => {
    const f = makePrivacyFixture('r-step');
    await executeToolCallsBatch({
      ...f.base,
      step: 1,
      calls: [
        { id: 's1', type: 'function', function: { name: 'files.extract_text', arguments: '{}' } },
        {
          id: 's2',
          type: 'function',
          function: { name: 'ext.exa.web_search_exa', arguments: '{}' },
        },
        {
          id: 's3',
          type: 'function',
          function: { name: 'memory.save', arguments: '{"text":"факт"}' },
        },
      ],
    });
    const extResult = f.base.messages.find((m) => m.role === 'tool' && m.tool_call_id === 's2');
    expect(extResult?.content).toContain('ASSISTANT_EXTERNAL_BLOCKED');
    expect(f.base.actions.propose).toHaveBeenCalledWith(
      expect.objectContaining({ tool: f.memorySaveTool, automatic: false }),
    );
  });

  it('после чтения файла блокирует внешние ext.* и в tainted-режиме требует подтверждения memory.save', async () => {
    const f = makePrivacyFixture('r1');
    // Шаг 1: чтение файла помечает прогон как sensitive + tainted.
    await executeToolCallsBatch({
      ...f.base,
      step: 1,
      calls: [
        { id: 'c1', type: 'function', function: { name: 'files.extract_text', arguments: '{}' } },
      ],
    });
    expect(f.base.context.hasSensitiveRead?.()).toBe(true);
    expect(f.base.context.isTainted?.()).toBe(true);

    // Шаг 2: ext.* блокируется, memory.save принудительно идёт в actions.propose с automatic=false.
    await executeToolCallsBatch({
      ...f.base,
      step: 2,
      calls: [
        {
          id: 'c2',
          type: 'function',
          function: { name: 'ext.exa.web_search_exa', arguments: '{}' },
        },
        {
          id: 'c3',
          type: 'function',
          function: { name: 'memory.save', arguments: '{"text":"факт"}' },
        },
      ],
    });
    const extResult = f.base.messages.find((m) => m.role === 'tool' && m.tool_call_id === 'c2');
    expect(extResult?.content).toContain('ASSISTANT_EXTERNAL_BLOCKED');
    expect(f.base.actions.propose).toHaveBeenCalledWith(
      expect.objectContaining({ tool: f.memorySaveTool, automatic: false }),
    );
  });

  it('ограничивает число вызовов за шаг (MAX_TOOL_CALLS_PER_STEP) и детектирует зацикливание 403-ошибок', () => {
    expect(MAX_TOOL_CALLS_PER_STEP).toBe(16);
    const guard = new RunLoopGuard();
    // Первая детерминированная ошибка даёт прогресс, повтор той же ошибки — нет.
    expect(
      guard.recordOutcome('files.extract_text', { fileId: 'f1' }, 'c1', 1, {
        ok: false,
        text: 'forbidden',
        errorCode: 'FILE_TEXT_FORBIDDEN',
      }).progressed,
    ).toBe(true);
    expect(
      guard.recordOutcome('files.extract_text', { fileId: 'f1' }, 'c2', 2, {
        ok: false,
        text: 'forbidden',
        errorCode: 'FILE_TEXT_FORBIDDEN',
      }).progressed,
    ).toBe(false);
    expect(guard.recordStep({ totalCalls: 1, progressedCalls: 0, maxDuplicateRepeat: 0 })).toBe(
      false,
    );
    expect(guard.recordStep({ totalCalls: 1, progressedCalls: 0, maxDuplicateRepeat: 0 })).toBe(
      true,
    );
  });
});

/** Собирает минимальное окружение для проверки taint/sensitive политики пакета вызовов. */
function makePrivacyFixture(runId: string) {
  const fileTool: AssistantToolDefinition = {
    id: 'files.extract_text',
    title: 'Файл: текст',
    description: 'Чтение файла',
    keywords: ['файл'],
    module: 'files',
    kind: 'read',
    hot: true,
    input: z.object({}),
  };
  const extTool: AssistantToolDefinition = {
    id: 'ext.exa.web_search_exa',
    title: 'Интернет: поиск',
    description: 'Поиск',
    keywords: ['поиск'],
    module: 'ext',
    kind: 'read',
    hot: true,
    input: z.object({}),
  };
  const memorySaveTool: AssistantToolDefinition = {
    id: 'memory.save',
    title: 'Блокнот: запомнить',
    description: 'Сохранить факт',
    keywords: ['память'],
    module: 'system',
    kind: 'read',
    hot: false,
    input: z.object({ text: z.string() }),
    card: {
      title: 'Запомнить',
      summary: () => 'Запомнить факт',
      fields: () => [],
      consequences: 'Появится в блокноте',
    },
  };
  const catalog = [fileTool, extTool, memorySaveTool];
  const fixedToolIds = new Set(['files.extract_text', 'ext.exa.web_search_exa', 'memory.save']);
  const messages: LlmMessage[] = [];
  const repo = {
    createToolCall: vi.fn(async () => 'tc-1'),
    finishToolCall: vi.fn(async () => undefined),
  } as unknown as AssistantRepository;
  const bus = { publish: vi.fn(async () => undefined) } as unknown as RunBusService;
  const actions = {
    propose: vi.fn(async () => ({ text: 'Ждёт подтверждения', action: { id: 'a1' } })),
  } as unknown as AssistantActionsService;
  const executor = {
    execute: vi.fn(async () => ({ ok: true as const, text: 'Текст файла' })),
    readJson: vi.fn(),
    callGet: vi.fn(),
  } as unknown as ToolExecutorService;
  const context = buildRunToolContext({
    runId,
    userId: 'u1',
    authorization: 'Bearer t',
    screen: { moduleId: null, cardKind: null, cardId: null },
    signal: new AbortController().signal,
    toolsAll: catalog,
    nativeToolIds: fixedToolIds,
    discoveredToolIds: new Set(),
    executor,
    memory: { port: vi.fn() } as never,
    logger: { info: vi.fn() } as never,
    excludeConfidential: true,
  });
  return {
    memorySaveTool,
    base: {
      runId,
      sessionId: 's1',
      userId: 'u1',
      authorization: 'Bearer t',
      autoExecute: true,
      messageId: 'm1',
      catalog,
      fixedToolIds,
      discoveredToolIds: new Set<string>(),
      context,
      messages,
      repo,
      bus,
      actions,
      executor,
    },
  };
}
