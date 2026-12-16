import { describe, expect, it, vi } from 'vitest';

import { build, drain, params } from './fixtures/runner-harness.js';

/** Пост-ран сжатие идёт внутри SSE-потока после message.completed (#1489). */

const COMPACTION = {
  id: 'cp-1',
  seq: 1,
  afterMessageId: 'msg-1',
  digest: '### Вопросы и темы сотрудника\n- тест',
  tokensBefore: 100_000,
  tokensAfter: 20,
  createdAt: '2026-12-13T10:00:00.000Z',
};

describe('AgentRunnerService: cache-safe сжатие (#1489)', () => {
  it('порядок SSE: message.completed → compaction.started → compaction.completed → run.completed', async () => {
    const { runner, bus, compaction } = build([
      [
        { type: 'text.delta', text: 'Готово.' },
        { type: 'usage', inputTokens: 100_000, outputTokens: 10 },
        { type: 'done', finishReason: 'stop' },
      ],
    ]);
    vi.mocked(compaction.compactAfterRun).mockResolvedValueOnce(COMPACTION);
    const eventsDone = drain(bus);
    runner.start(params);
    const events = await eventsDone;
    const types = events.map((event) => event.type);
    expect(types.indexOf('message.completed')).toBeGreaterThanOrEqual(0);
    expect(types.indexOf('message.completed')).toBeLessThan(types.indexOf('compaction.started'));
    expect(types.indexOf('compaction.started')).toBeLessThan(types.indexOf('compaction.completed'));
    expect(types.indexOf('compaction.completed')).toBeLessThan(types.indexOf('run.completed'));
    expect(events.find((event) => event.type === 'compaction.completed')?.data).toMatchObject({
      compaction: COMPACTION,
    });
    expect(compaction.compactAfterRun).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'session-1',
        afterMessageId: 'msg-1',
        finalText: 'Готово.',
        contextTokens: 100_000,
      }),
    );
  });

  it('ошибка сжатия не валит прогон: compaction.failed и run.completed', async () => {
    const { runner, bus, fake, compaction } = build([
      [
        { type: 'text.delta', text: 'Готово.' },
        { type: 'usage', inputTokens: 100_000, outputTokens: 10 },
        { type: 'done', finishReason: 'stop' },
      ],
    ]);
    vi.mocked(compaction.compactAfterRun).mockRejectedValueOnce(new Error('boom'));
    const eventsDone = drain(bus);
    runner.start(params);
    const events = await eventsDone;
    const types = events.map((event) => event.type);
    expect(types).toContain('compaction.failed');
    expect(types.at(-1)).toBe('run.completed');
    expect(fake.runs.get('run-1')?.status).toBe('completed');
    expect(fake.messages.find((row) => row.role === 'assistant')?.text).toBe('Готово.');
  });

  it('overflow на шаге 1: один аварийный pre-run проход и повтор шага', async () => {
    const { runner, bus, compaction, fake } = build([
      { error: new Error('context_length_exceeded: maximum context length') },
      [
        { type: 'text.delta', text: 'Ответ после сжатия.' },
        { type: 'usage', inputTokens: 500, outputTokens: 10 },
        { type: 'done', finishReason: 'stop' },
      ],
    ]);
    const oldRow = {
      id: 'u-old',
      sessionId: 'session-1',
      runId: 'old-run',
      role: 'user',
      text: 'старый вопрос',
      errorCode: null,
      createdAt: new Date('2026-12-12T09:00:00.000Z'),
      actions: [],
    };
    vi.mocked(compaction.buildHistory)
      .mockResolvedValueOnce({ prior: [], rows: [oldRow], checkpoint: null })
      .mockResolvedValueOnce({ prior: [], rows: [], checkpoint: null });
    vi.mocked(compaction.compactBeforeRun).mockResolvedValueOnce({
      ...COMPACTION,
      tokensBefore: 110_000,
    });
    const eventsDone = drain(bus);
    runner.start(params);
    const events = await eventsDone;
    expect(compaction.compactBeforeRun).toHaveBeenCalledTimes(1);
    expect(events.map((event) => event.type)).toContain('compaction.completed');
    expect(fake.messages.find((row) => row.role === 'assistant')?.text).toBe('Ответ после сжатия.');
  });

  it('pre-run safeguard: при переполненном префиксе сжимает до шага и пересобирает историю', async () => {
    const { runner, bus, compaction } = build([
      [
        { type: 'text.delta', text: 'Ответ.' },
        { type: 'usage', inputTokens: 1_000, outputTokens: 10 },
        { type: 'done', finishReason: 'stop' },
      ],
    ]);
    const oldRow = {
      id: 'u-old',
      sessionId: 'session-1',
      runId: 'old-run',
      role: 'user',
      text: 'старый вопрос',
      reasoning: null,
      errorCode: null,
      createdAt: new Date('2026-12-12T09:00:00.000Z'),
      runStatus: null,
      runStartedAt: null,
      runFinishedAt: null,
      notes: [],
      toolCalls: [],
      actions: [],
      actionBatch: null,
    };
    vi.mocked(compaction.buildHistory)
      .mockResolvedValueOnce({
        prior: [{ role: 'user', content: 'а'.repeat(320_000) }],
        rows: [oldRow],
        checkpoint: null,
      })
      .mockResolvedValueOnce({
        prior: [],
        rows: [],
        checkpoint: null,
      });
    vi.mocked(compaction.compactBeforeRun).mockResolvedValueOnce({
      ...COMPACTION,
      tokensBefore: 110_000,
    });
    const eventsDone = drain(bus);
    runner.start(params);
    const events = await eventsDone;
    const types = events.map((event) => event.type);
    expect(types).toContain('compaction.started');
    expect(types).toContain('compaction.completed');
    expect(compaction.compactBeforeRun).toHaveBeenCalledTimes(1);
    expect(types.at(-1)).toBe('run.completed');
  });

  it('pre-run safeguard с checkpoint: пустой sourceRows берёт anchor из текущего вопроса', async () => {
    const { runner, bus, compaction } = build([
      [
        { type: 'text.delta', text: 'Ответ.' },
        { type: 'usage', inputTokens: 1_000, outputTokens: 10 },
        { type: 'done', finishReason: 'stop' },
      ],
    ]);
    const currentQuestion = {
      id: 'u-current',
      sessionId: 'session-1',
      runId: 'run-1',
      role: 'user',
      text: 'новый вопрос',
      errorCode: null,
      createdAt: new Date('2026-12-13T10:00:00.000Z'),
      actions: [],
    };
    const cp = {
      id: 'cp-1',
      sessionId: 'session-1',
      seq: 1,
      afterMessageId: 'a-old',
      tailFromMessageId: null,
      digest: '### Вопросы и темы сотрудника\n- старая тема',
      tokensBefore: 110_000,
      tokensAfter: 10_000,
      modelId: 'fake-model',
      createdAt: new Date('2026-12-13T09:00:00.000Z'),
    };
    vi.mocked(compaction.buildHistory)
      .mockResolvedValueOnce({
        prior: [
          { role: 'user', content: 'а'.repeat(320_000) },
          { role: 'user', content: 'новый вопрос' },
        ],
        rows: [currentQuestion],
        checkpoint: cp,
      })
      .mockResolvedValueOnce({ prior: [], rows: [], checkpoint: cp });
    vi.mocked(compaction.compactBeforeRun).mockResolvedValueOnce({
      ...COMPACTION,
      afterMessageId: 'u-current',
      tokensBefore: 110_000,
    });
    const eventsDone = drain(bus);
    runner.start(params);
    const events = await eventsDone;
    expect(events.find((event) => event.type === 'compaction.started')?.data).toMatchObject({
      afterMessageId: 'u-current',
    });
    expect(events.map((event) => event.type)).toContain('compaction.completed');
    expect(compaction.compactBeforeRun).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceRows: [],
        currentQuestion,
        anchorMessageId: 'u-current',
      }),
    );
  });
});
