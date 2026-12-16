import { describe, expect, it, vi } from 'vitest';

import type { AssistantRepository } from '../assistant.repository.js';
import type { AiSettingsService } from '../providers/ai-settings.service.js';
import type { LlmStreamEvent } from '../providers/llm-provider.port.js';
import { RunBusService, type RunEvent } from '../run-bus.service.js';
import type { ToolExecutorService } from '../tools/tool-executor.service.js';
import { AgentRunnerService } from './agent-runner.service.js';
import { build, drain, logger, params } from './fixtures/runner-harness.js';

/**
 * Анти-цикл, мягкая посадка, сохранение bestText и пачки >8 вызовов (#1562).
 * Вынесены из `agent-runner.test.ts` по I5, чтобы тестовые файлы не
 * перешагивали порог 300 строк.
 */
describe('AgentRunnerService: анти-цикл и мягкая посадка (#1562)', () => {
  it('анти-цикл: дублирующие вызовы пропускаются и прогон мягко завершается ответом', async () => {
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
    // Шаг 4: «мягкая посадка» с итоговым ответом и пустым tools[].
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

    expect(executor.execute).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(4);
    expect(requests.at(-1)?.tools).toEqual([]);
    expect(events.at(-1)?.type).toBe('run.completed');
    expect(fake.runs.get('run-1')?.status).toBe('completed');
    expect(fake.messages[0]?.text).toBe('Проверил ваши задачи: в работе №5 «Тест».');
    expect(fake.messages[0]?.errorCode).toBeNull();
  });

  it('потолок maxSteps: вместо ошибки делает мягкую посадку с итогом', async () => {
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

  it('сбой после короткого обрывка на следующем шаге сохраняет более содержательный bestText', async () => {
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
      {
        buildHistory: vi.fn(async () => ({ prior: [], rows: [], checkpoint: null })),
        compactAfterRun: vi.fn(),
        compactBeforeRun: vi.fn(),
      } as never,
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

  it('дубль во второй пачке (>8 вызовов) не затирает кэш RunLoopGuard на следующем шаге', async () => {
    const nineCallsStep: LlmStreamEvent[] = [
      ...Array.from({ length: 8 }, (_, index) => ({
        type: 'tool_call' as const,
        call: {
          id: `call_u_${index}`,
          type: 'function' as const,
          function: { name: 'tasks.list', arguments: JSON.stringify({ search: `q-${index}` }) },
        },
      })),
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
