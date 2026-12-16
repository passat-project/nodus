import { describe, expect, it, vi } from 'vitest';
import type { PinoLogger } from 'nestjs-pino';

import type { AssistantContextRepository } from '../assistant-context.repository.js';
import {
  type AssistantRepository,
  type ContextCheckpointRow,
  type MessageRow,
} from '../assistant.repository.js';
import type { ResolvedProvider } from '../providers/ai-settings.service.js';
import type {
  LlmChatRequest,
  LlmProvider,
  LlmStreamEvent,
} from '../providers/llm-provider.port.js';
import { COMPACTION_PROMPT } from './compaction.js';
import { AssistantCompactionService } from './compaction.service.js';

/** Cache-safe сжатие контекста (#1489): чекпоинты, fork и fallback. */

const SESSION = '11111111-1111-4111-8111-111111111111';

function row(id: string, role: string, text: string, offset = 0): MessageRow {
  return {
    id,
    sessionId: SESSION,
    runId: 'run-1',
    role,
    text,
    reasoning: null,
    errorCode: null,
    createdAt: new Date(Date.UTC(2026, 11, 13, 10, 0, offset)),
    runStatus: null,
    runStartedAt: null,
    runFinishedAt: null,
    notes: [],
    toolCalls: [],
    actions: [],
    actionBatch: null,
  };
}

function checkpoint(patch: Partial<ContextCheckpointRow> = {}): ContextCheckpointRow {
  return {
    id: 'cp-1',
    sessionId: SESSION,
    seq: 1,
    afterMessageId: 'a-1',
    tailFromMessageId: 'u-2',
    digest: '### Вопросы и темы сотрудника\n- старый вопрос',
    tokensBefore: 120_000,
    tokensAfter: 15_000,
    modelId: 'model-1',
    createdAt: new Date('2026-12-13T10:05:00.000Z'),
    ...patch,
  };
}

function makeProvider(handler: (request: LlmChatRequest) => AsyncIterable<LlmStreamEvent>) {
  const requests: LlmChatRequest[] = [];
  const provider: LlmProvider = {
    listModels: vi.fn(async () => []),
    streamChat: (request) => {
      requests.push(request);
      return handler(request);
    },
  };
  return { provider, requests };
}

function makeService(
  provider: LlmProvider,
  rows: MessageRow[],
  cp: ContextCheckpointRow | null = null,
) {
  const repo = {
    listHistoryMessages: vi.fn(
      async (
        _sessionId: string,
        options: { excludeId?: string; createdAt?: { gte?: Date; gt?: Date } } = {},
      ) =>
        rows.filter((item) => {
          if (options.excludeId && item.id === options.excludeId) return false;
          if (options.createdAt?.gte && item.createdAt < options.createdAt.gte) return false;
          if (options.createdAt?.gt && item.createdAt <= options.createdAt.gt) return false;
          return true;
        }),
    ),
    findMessageTime: vi.fn(
      async (_sessionId: string, id: string) =>
        rows.find((item) => item.id === id)?.createdAt ?? null,
    ),
  };
  const created: Record<string, unknown>[] = [];
  const contextRepo = {
    latestContextCheckpoint: vi.fn(async () => cp),
    createContextCheckpoint: vi.fn(async (data: Record<string, unknown>) => {
      created.push(data);
      return { id: 'cp-new', createdAt: new Date('2026-12-13T11:00:00.000Z'), ...data };
    }),
  };
  const logger = { setContext: vi.fn(), warn: vi.fn(), info: vi.fn(), error: vi.fn() };
  const service = new AssistantCompactionService(
    repo as unknown as AssistantRepository,
    contextRepo as unknown as AssistantContextRepository,
    logger as unknown as PinoLogger,
  );
  const resolved = {
    providerId: 'p-1',
    providerName: 'Тест',
    modelId: 'model-1',
    model: { id: 'model-1', tools: true, vision: false, enabled: true, contextWindow: 200_000 },
    instructions: '',
    provider,
  } as unknown as ResolvedProvider;
  return { service, repo, contextRepo, created, resolved, logger };
}

describe('AssistantCompactionService: buildHistory (#1489)', () => {
  it('без checkpoint отдаёт всю историю через toLlmHistory', async () => {
    const rows = [row('u-1', 'user', 'Вопрос 1', 0), row('a-1', 'assistant', 'Ответ 1', 1)];
    const { service } = makeService(makeProvider(async function* () {}).provider, rows);
    const history = await service.buildHistory(SESSION, 'excluded');
    expect(history.checkpoint).toBeNull();
    expect(history.rows.map((item) => item.id)).toEqual(['u-1', 'a-1']);
    expect(history.prior).toEqual([
      { role: 'user', content: 'Вопрос 1' },
      { role: 'assistant', content: 'Ответ 1' },
    ]);
  });

  it('35+ сообщений без checkpoint идут append-only — скользящего окна 30 нет', async () => {
    const rows = Array.from({ length: 40 }, (_, index) =>
      row(
        index % 2 === 0 ? `u-${index}` : `a-${index}`,
        index % 2 === 0 ? 'user' : 'assistant',
        `Реплика ${index}`,
        index,
      ),
    );
    const { service } = makeService(makeProvider(async function* () {}).provider, rows);
    const first = await service.buildHistory(SESSION);
    expect(first.prior).toHaveLength(40);
    rows.push(row('u-new', 'user', 'Новый вопрос', 50));
    const second = await service.buildHistory(SESSION);
    expect(second.prior.slice(0, 40)).toEqual(first.prior);
    expect(second.prior.at(-1)).toEqual({ role: 'user', content: 'Новый вопрос' });
  });

  it('с checkpoint: digest-блок + дословный хвост от tailFromMessageId', async () => {
    const rows = [
      row('u-1', 'user', 'Старое', 0),
      row('a-1', 'assistant', 'Старый ответ', 1),
      row('u-2', 'user', 'Свежий вопрос', 2),
      row('a-2', 'assistant', 'Свежий ответ', 3),
    ];
    const { service } = makeService(
      makeProvider(async function* () {}).provider,
      rows,
      checkpoint({ tailFromMessageId: 'u-2' }),
    );
    const history = await service.buildHistory(SESSION);
    expect(history.prior[0]).toMatchObject({
      role: 'user',
      content: expect.stringContaining('ДАННЫЕ'),
    });
    expect(history.prior[0]?.content).toContain('старый вопрос');
    expect(history.prior.slice(1)).toEqual([
      { role: 'user', content: 'Свежий вопрос' },
      { role: 'assistant', content: 'Свежий ответ' },
    ]);
  });

  it('tailFromMessageId=null — только сообщения строго после afterMessageId', async () => {
    const rows = [
      row('u-1', 'user', 'Старое', 0),
      row('a-1', 'assistant', 'Старый ответ', 1),
      row('u-3', 'user', 'Новый вопрос', 2),
    ];
    const { service } = makeService(
      makeProvider(async function* () {}).provider,
      rows,
      checkpoint({ tailFromMessageId: null, afterMessageId: 'a-1' }),
    );
    const history = await service.buildHistory(SESSION);
    expect(history.prior.slice(1)).toEqual([{ role: 'user', content: 'Новый вопрос' }]);
  });
});

describe('AssistantCompactionService: compactAfterRun (#1489)', () => {
  it('делает cache-safe fork с тем же tools[], sessionId, toolChoice=none и сохраняет checkpoint', async () => {
    const rows = [row('u-1', 'user', 'Вопрос', 0), row('a-1', 'assistant', 'Финальный ответ', 1)];
    const { provider, requests } = makeProvider(async function* () {
      yield { type: 'text.delta', text: '### Вопросы и темы сотрудника\n- Вопрос' };
      yield { type: 'usage', inputTokens: 1_000, outputTokens: 20, cachedInputTokens: 750 };
      yield { type: 'done', finishReason: 'stop' };
    });
    const { service, created, resolved, logger } = makeService(provider, rows);
    const tools = [
      {
        type: 'function' as const,
        function: { name: 'tasks.list', description: 'Задачи', parameters: {} },
      },
    ];
    const prefix = [
      { role: 'system' as const, content: 'Ты ассистент' },
      { role: 'user' as const, content: 'Вопрос' },
    ];
    const controller = new AbortController();
    const compaction = await service.compactAfterRun({
      sessionId: SESSION,
      afterMessageId: 'a-1',
      finalText: 'Финальный ответ',
      resolved,
      tools,
      prefixMessages: prefix,
      contextRows: rows,
      contextTokens: 105_000,
      signal: controller.signal,
    });

    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      model: 'model-1',
      tools,
      toolChoice: 'none',
      sessionId: SESSION,
      signal: controller.signal,
    });
    expect(requests[0]?.messages.slice(-2)).toEqual([
      { role: 'assistant', content: 'Финальный ответ' },
      { role: 'user', content: COMPACTION_PROMPT },
    ]);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      sessionId: SESSION,
      seq: 1,
      afterMessageId: 'a-1',
      tailFromMessageId: 'u-1',
      tokensBefore: 105_000,
      modelId: 'model-1',
    });
    expect(compaction).toMatchObject({
      id: 'cp-new',
      seq: 1,
      afterMessageId: 'a-1',
      tokensBefore: 105_000,
    });
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        inputTokens: 1_000,
        cachedInputTokens: 750,
        compactionCacheHitPct: 75,
      }),
      'Assistant context compacted',
    );
  });

  it('при отказе tool_choice=none делает fallback без tools[]', async () => {
    const rows = [row('u-1', 'user', 'Вопрос', 0), row('a-1', 'assistant', 'Ответ', 1)];
    let call = 0;
    const { provider, requests } = makeProvider(async function* () {
      call += 1;
      if (call === 1) throw new Error('HTTP 400 tool_choice not supported');
      yield { type: 'text.delta', text: '### Вопросы и темы сотрудника\n- Fallback' };
      yield { type: 'done', finishReason: 'stop' };
    });
    const { service, created, resolved } = makeService(provider, rows);
    const compaction = await service.compactAfterRun({
      sessionId: SESSION,
      afterMessageId: 'a-1',
      finalText: 'Ответ',
      resolved,
      tools: [
        {
          type: 'function',
          function: { name: 'tasks.list', description: 'Задачи', parameters: {} },
        },
      ],
      prefixMessages: [{ role: 'system', content: 'Ты ассистент' }],
      contextRows: rows,
      contextTokens: 101_000,
      signal: new AbortController().signal,
    });

    expect(requests).toHaveLength(2);
    expect(requests[1]?.tools).toBeUndefined();
    expect(requests[1]?.messages[0]?.role).toBe('system');
    expect(compaction.digest).toContain('Fallback');
    expect(created[0]?.modelId).toBe('model-1');
  });
});
