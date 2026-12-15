import { describe, expect, it, vi } from 'vitest';

import { AgentRunnerService } from './agent-runner.service.js';
import type { RunEvent } from '../run-bus.service.js';
import type { AssistantRepository } from '../assistant.repository.js';
import type { AiSettingsService } from '../providers/ai-settings.service.js';
import type { LlmStreamEvent } from '../providers/llm-provider.port.js';
import type { ToolExecutorService } from '../tools/tool-executor.service.js';
import { RunBusService } from '../run-bus.service.js';
import { build, drain, logger, params } from './fixtures/runner-harness.js';

/**
 * Агентный цикл (#893): вызов инструмента → результат → финальный текст;
 * отмена сотрудником; лимит шагов; ошибка провайдера. Провайдер и
 * исполнитель инструментов — фейки из fixtures/runner-harness.
 */

describe('AgentRunnerService: цикл (#893)', () => {
  it('вызов инструмента → результат → финальный текст и usage', async () => {
    const { runner, bus, fake, executor, compaction } = build([
      [
        { type: 'reasoning.delta', text: 'Нужно посмотреть задачи. ' },
        {
          type: 'tool_call',
          call: {
            id: 'call_a',
            type: 'function',
            function: { name: 'tasks.list', arguments: '{"scope":"mine","limit":5}' },
          },
        },
        { type: 'usage', inputTokens: 100, outputTokens: 20 },
        { type: 'done', finishReason: 'tool_calls' },
      ],
      [
        { type: 'text.delta', text: 'У вас одна задача: ' },
        { type: 'text.delta', text: '№5 «Тест».' },
        { type: 'usage', inputTokens: 150, outputTokens: 30 },
        { type: 'done', finishReason: 'stop' },
      ],
    ]);
    const streamDone = drain(bus);
    runner.start(params);
    const events = await streamDone;

    expect(executor.execute).toHaveBeenCalledTimes(1);
    const types = events.map((event) => event.type);
    expect(types[0]).toBe('run.started');
    expect(types).toContain('tool.started');
    expect(types).toContain('tool.finished');
    expect(types).toContain('message.delta');
    expect(types).toContain('reasoning.delta');
    expect(types.at(-1)).toBe('run.completed');

    const completed = events.find((event) => event.type === 'message.completed');
    expect(completed?.data).toMatchObject({
      text: 'У вас одна задача: №5 «Тест».',
      reasoning: 'Нужно посмотреть задачи. ',
    });
    const finishedRun = fake.runs.get('run-1');
    expect(finishedRun?.status).toBe('completed');
    expect(finishedRun?.inputTokens).toBe(250);
    expect(finishedRun?.outputTokens).toBe(50);
    // Заполнение контекста — токены ПОСЛЕДНЕГО запроса (150), не сумма шагов
    // (250): от этого зависит порог сжатия 50% (#943).
    expect(finishedRun?.contextTokens).toBe(150);
    expect(events.find((event) => event.type === 'run.completed')?.data).toMatchObject({
      contextTokens: 150,
    });
    // Порог не достигнут (дефолтное окно 128k), но решение о сжатии принимает
    // сервис — раннер обязан передать ему актуальное заполнение.
    expect(vi.mocked(compaction.scheduleAfterRun)).toHaveBeenCalledWith('session-1', 150);
    // Вызов инструмента сохранён с результатом и ссылкой «Открыть».
    const toolCall = [...fake.toolCalls.values()][0];
    expect(toolCall).toMatchObject({ status: 'done', href: '?cards=task:1' });
    // Человекочитаемое название несётся и в started, и в finished: после
    // выполнения строка не должна превращаться в сырой id (замечание владельца).
    for (const type of ['tool.started', 'tool.finished']) {
      const event = events.find((item) => item.type === type);
      expect((event?.data as { title?: string }).title).toBe('Задачи: список');
    }
  });

  it('отмена: стрим останавливается, частичный текст сохранён, статус cancelled', async () => {
    // Бесконечный поток дельт: отменяем после третьей.
    const infinite: LlmStreamEvent[] = Array.from({ length: 50 }, (_, index) => ({
      type: 'text.delta' as const,
      text: `токен${index} `,
    }));
    const { runner, bus, fake } = build([[...infinite, { type: 'done', finishReason: 'stop' }]]);
    const events: RunEvent[] = [];
    bus.stream('run-1', 0, { terminal: false }).subscribe((event) => {
      events.push(event);
      if (
        event.type === 'message.delta' &&
        events.filter((e) => e.type === 'message.delta').length === 3
      ) {
        runner.cancel('run-1');
      }
    });
    runner.start(params);
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('run.cancelled'), { timeout: 3_000 });

    expect(fake.runs.get('run-1')?.status).toBe('cancelled');
    const message = fake.messages[0];
    expect(message?.text).toContain('токен0');
    expect(message?.errorCode).toBeNull();
    // Длительность хода работы до остановки (#1422): свёрнутая строка вживую
    // и после перечитывания истории совпадает.
    const cancelled = events.at(-1)!;
    expect(cancelled.type).toBe('run.cancelled');
    expect(typeof (cancelled.data as { workMs?: number }).workMs).toBe('number');
  });

  it('анти-цикл: дублирующие вызовы пропускаются и прогон мягко завершается ответом (#1562)', async () => {
    const callStep: LlmStreamEvent[] = [
      {
        type: 'tool_call',
        call: {
          id: 'call_loop',
          type: 'function',
          function: { name: 'tasks.list', arguments: '{}' },
        },
      },
      { type: 'done', finishReason: 'tool_calls' },
    ];
    // Шаг 1: реальный вызов; Шаг 2: первый дубль (подсказка); Шаг 3: второй дубль (стоп);
    // Шаг 4: «мягкая посадка» с итоговым ответом без ошибок.
    const { runner, bus, fake, executor, requests } = build([
      callStep,
      callStep,
      callStep,
      [
        { type: 'text.delta', text: 'Проверил ваши задачи: в работе №5 «Тест».' },
        { type: 'done', finishReason: 'stop' },
      ],
    ]);
    const streamDone = drain(bus);
    runner.start(params);
    const events = await streamDone;

    // Реальный API-запрос выполнен только ОДИН раз, повторные — отсечены LoopGuard.
    expect(executor.execute).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(4);
    expect(requests.at(-1)?.tools).toEqual([]);
    expect(events.at(-1)?.type).toBe('run.completed');
    expect(fake.runs.get('run-1')?.status).toBe('completed');
    expect(fake.messages[0]?.text).toBe('Проверил ваши задачи: в работе №5 «Тест».');
    expect(fake.messages[0]?.errorCode).toBeNull();
  });

  it('потолок maxSteps: вместо ошибки делает мягкую посадку с итогом (#1562)', async () => {
    // 30 уникальных вызовов (потолок maxSteps = 30), затем шаг-посадка.
    const uniqueSteps: LlmStreamEvent[][] = Array.from({ length: 30 }, (_, index) => [
      {
        type: 'tool_call',
        call: {
          id: `call_${index}`,
          type: 'function',
          function: { name: 'tasks.list', arguments: JSON.stringify({ search: `q-${index}` }) },
        },
      },
      { type: 'done', finishReason: 'tool_calls' },
    ]);
    const { runner, bus, fake, executor, requests } = build([
      ...uniqueSteps,
      [
        { type: 'text.delta', text: 'Успел проверить 30 выборок задач.' },
        { type: 'done', finishReason: 'stop' },
      ],
    ]);
    const streamDone = drain(bus);
    runner.start(params);
    const events = await streamDone;

    expect(executor.execute).toHaveBeenCalledTimes(30);
    expect(requests).toHaveLength(31);
    expect(requests.at(-1)?.tools).toEqual([]);
    expect(events.at(-1)?.type).toBe('run.completed');
    expect(fake.runs.get('run-1')?.status).toBe('completed');
    expect(fake.messages[0]?.text).toBe('Успел проверить 30 выборок задач.');
  });

  it('ошибка провайдера: понятный код и статус failed', async () => {
    const { runner, bus, fake } = build([
      [
        { type: 'text.delta', text: 'Начал отвечать' },
        // Провайдер обрывается: имитируем ошибку через исключение в потоке.
      ],
    ]);
    const provider = {
      async *streamChat(): AsyncIterable<LlmStreamEvent> {
        yield { type: 'text.delta', text: 'Начал' };
        throw Object.assign(new Error('rate limited'), {
          name: 'LlmProviderError',
          code: 'provider_rate_limited',
        });
      },
      listModels: async () => [],
    };
    // Перехватываем resolveForRun на «плохого» провайдера.
    const settings = {
      resolveForRun: async () => ({
        providerId: 'p',
        providerName: 'Фейк',
        modelId: 'm',
        model: { id: 'm', tools: true, vision: false, enabled: true },
        instructions: '',
        provider,
      }),
    };
    const bus2 = new RunBusService(fake.repo as unknown as AssistantRepository, logger as never);
    const mcp2 = { resolveEnabled: async () => [] };
    const runner2 = new AgentRunnerService(
      fake.repo as unknown as AssistantRepository,
      settings as unknown as AiSettingsService,
      mcp2 as never,
      { execute: vi.fn() } as unknown as ToolExecutorService,
      { propose: vi.fn() } as never,
      { promptLines: vi.fn(async () => []), port: vi.fn() } as never,
      { historyPrefix: vi.fn(async () => []), scheduleAfterRun: vi.fn() } as never,
      bus2,
      { register: vi.fn(() => () => undefined), notify: vi.fn() } as never,
      logger as never,
    );
    const streamDone = new Promise<RunEvent[]>((resolve) => {
      const events: RunEvent[] = [];
      bus2.stream('run-1', 0, { terminal: false }).subscribe({
        next: (event) => events.push(event),
        complete: () => resolve(events),
      });
    });
    runner2.start(params);
    const events = await streamDone;
    expect(events.at(-1)?.type).toBe('run.error');
    expect(fake.runs.get('run-1')?.status).toBe('failed');
    // Частичный текст не потерян — сотрудник видит, что успело прийти.
    expect(fake.messages[0]?.text).toBe('Начал');
    void runner;
    void bus;
  });

  it('сбой после короткого обрывка на следующем шаге сохраняет более содержательный bestText (#1562)', async () => {
    const { fake } = build([]);
    let step = 0;
    const provider = {
      async *streamChat(): AsyncIterable<LlmStreamEvent> {
        step += 1;
        if (step === 1) {
          yield {
            type: 'text.delta',
            text: 'Найдена задача №5 «Смета», исполнитель Петров, срок 20 ноя.',
          };
          yield {
            type: 'tool_call',
            call: {
              id: 'call_1',
              type: 'function',
              function: { name: 'tasks.list', arguments: '{}' },
            },
          };
          yield { type: 'done', finishReason: 'tool_calls' };
          return;
        }
        yield { type: 'text.delta', text: 'Сейчас…' };
        throw Object.assign(new Error('rate limited'), {
          name: 'LlmProviderError',
          code: 'provider_rate_limited',
        });
      },
      listModels: async () => [],
    };
    const settings = {
      resolveForRun: async () => ({
        providerId: 'p',
        providerName: 'Фейк',
        modelId: 'm',
        model: { id: 'm', tools: true, vision: false, enabled: true },
        instructions: '',
        provider,
      }),
    };
    const bus2 = new RunBusService(fake.repo as unknown as AssistantRepository, logger as never);
    const runner2 = new AgentRunnerService(
      fake.repo as unknown as AssistantRepository,
      settings as unknown as AiSettingsService,
      { resolveEnabled: async () => [] } as never,
      {
        execute: vi.fn(async () => ({ ok: true, text: 'Задачи: 1' })),
      } as unknown as ToolExecutorService,
      { propose: vi.fn() } as never,
      { promptLines: vi.fn(async () => []), port: vi.fn() } as never,
      { historyPrefix: vi.fn(async () => []), scheduleAfterRun: vi.fn() } as never,
      bus2,
      { register: vi.fn(() => () => undefined), notify: vi.fn() } as never,
      logger as never,
    );
    const streamDone = new Promise<RunEvent[]>((resolve) => {
      const events: RunEvent[] = [];
      bus2.stream('run-1', 0, { terminal: false }).subscribe({
        next: (event) => events.push(event),
        complete: () => resolve(events),
      });
    });
    runner2.start(params);
    const events = await streamDone;
    expect(events.at(-1)?.type).toBe('run.error');
    expect(fake.messages[0]?.text).toBe(
      'Найдена задача №5 «Смета», исполнитель Петров, срок 20 ноя.',
    );
  });

  it('дубль во второй пачке (>8 вызовов) не затирает кэш RunLoopGuard на следующем шаге (#1562)', async () => {
    const nineCallsStep: LlmStreamEvent[] = [
      ...Array.from({ length: 8 }, (_, index) => ({
        type: 'tool_call' as const,
        call: {
          id: `call_u_${index}`,
          type: 'function' as const,
          function: { name: 'tasks.list', arguments: JSON.stringify({ search: `q-${index}` }) },
        },
      })),
      // 9-й вызов (уже вторая пачка) дублирует q-0 из первой пачки.
      {
        type: 'tool_call' as const,
        call: {
          id: 'call_dup_in_batch2',
          type: 'function' as const,
          function: { name: 'tasks.list', arguments: JSON.stringify({ search: 'q-0' }) },
        },
      },
      { type: 'done' as const, finishReason: 'tool_calls' },
    ];
    // На следующем шаге модель снова вызывает q-0: он должен отсечься кэшем RunLoopGuard.
    const repeatQ0Step: LlmStreamEvent[] = [
      {
        type: 'tool_call',
        call: {
          id: 'call_repeat_q0',
          type: 'function',
          function: { name: 'tasks.list', arguments: JSON.stringify({ search: 'q-0' }) },
        },
      },
      { type: 'done', finishReason: 'tool_calls' },
    ];
    const { runner, bus, executor } = build([
      nineCallsStep,
      repeatQ0Step,
      [
        { type: 'text.delta', text: 'Проверил 8 выборок без повторов.' },
        { type: 'done', finishReason: 'stop' },
      ],
    ]);
    const streamDone = drain(bus);
    runner.start(params);
    const events = await streamDone;

    expect(events.at(-1)?.type).toBe('run.completed');
    expect(executor.execute).toHaveBeenCalledTimes(8);
  });
});

describe('RunBusService: восстановление потока (#893)', () => {
  it('после Last-Event-ID отдаёт только пропущенные события, без дублей', async () => {
    const { runner, bus, fake } = build([
      [
        { type: 'text.delta', text: 'а' },
        { type: 'done', finishReason: 'stop' },
      ],
    ]);
    const all = drain(bus);
    runner.start(params);
    const events = await all;
    const afterThird = events.filter((event) => event.seq > (events[2]?.seq ?? 0));

    const replayed: RunEvent[] = [];
    await new Promise<void>((resolve) => {
      bus.stream('run-1', events[2]?.seq ?? 0, { terminal: true }).subscribe({
        next: (event) => replayed.push(event),
        complete: () => resolve(),
      });
    });
    expect(replayed.map((event) => event.seq)).toEqual(afterThird.map((event) => event.seq));
    expect(fake.events.length).toBeGreaterThan(0);
  });
});
