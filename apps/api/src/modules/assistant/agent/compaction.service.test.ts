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
    listAllMessages: vi.fn(async () => rows),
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
      yield { type: 'done', finishReason: 'stop' };
    });
    const { service, created, resolved } = makeService(provider, rows);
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

describe('AssistantCompactionService: compactBeforeRun (#1489)', () => {
  it('успешно сжимает до шага через модель без tools и сохраняет checkpoint', async () => {
    const rows = [
      row('u-1', 'user', 'Покажи задачи', 0),
      row('a-1', 'assistant', 'У вас три задачи', 1),
    ];
    const { provider, requests } = makeProvider(async function* () {
      yield { type: 'text.delta', text: '### Вопросы и темы сотрудника\n- Задачи' };
      yield { type: 'done', finishReason: 'stop' };
    });
    const { service, created, resolved } = makeService(provider, rows);
    const compaction = await service.compactBeforeRun({
      sessionId: SESSION,
      sourceRows: rows,
      anchorMessageId: 'a-1',
      resolved,
      signal: new AbortController().signal,
    });
    expect(requests[0]?.tools).toBeUndefined();
    expect(compaction?.digest).toContain('Задачи');
    expect(created[0]).toMatchObject({ afterMessageId: 'a-1', modelId: 'model-1' });
  });

  it('при сбое провайдера сохраняет детерминированный дайджест (сессия не застревает)', async () => {
    const rows = [
      row('u-1', 'user', 'Покажи задачи', 0),
      row('a-1', 'assistant', 'У вас три задачи', 1),
    ];
    const { provider } = makeProvider(async function* () {
      yield* [] as LlmStreamEvent[];
      throw new Error('network');
    });
    const { service, created, resolved } = makeService(provider, rows);
    const compaction = await service.compactBeforeRun({
      sessionId: SESSION,
      sourceRows: rows,
      anchorMessageId: 'a-1',
      resolved,
      signal: new AbortController().signal,
    });
    expect(compaction).not.toBeNull();
    expect(compaction?.digest).toContain('Покажи задачи');
    expect(created[0]).toMatchObject({ afterMessageId: 'a-1', modelId: null });
  });
});
