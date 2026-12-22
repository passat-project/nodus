import { describe, expect, it, vi } from 'vitest';
import type { PinoLogger } from 'nestjs-pino';

import type { AssistantRepository } from '../assistant.repository.js';
import type { RunBusService } from '../run-bus.service.js';
import { AgentRunnerService, MAX_ACTIVE_RUNS_PER_USER } from './agent-runner.service.js';
import { AssistantContinuationService } from './continuation.service.js';
import { RunCompletionNotifier } from './run-completion.js';
import { build, drain, params } from './fixtures/runner-harness.js';

/** Тесты жизненного цикла AgentRunnerService и AssistantContinuationService (recovery, shutdown, лимиты). */
describe('AgentRunnerService lifecycle & limits', () => {
  it('onModuleInit восстанавливает зависшие running-прогоны; onModuleDestroy прерывает активные', async () => {
    let releaseStream!: () => void;
    const hold = new Promise<void>((resolve) => {
      releaseStream = resolve;
    });
    const repo = {
      recoverRunningRuns: vi.fn(async () => 2),
      createMessage: vi.fn(async () => ({ id: 'm1' })),
      claimQueuedRunToRunning: vi.fn(async () => true),
      finishMessage: vi.fn(async () => undefined),
      updateRun: vi.fn(async () => undefined),
    };
    const settings = {
      resolveForRun: vi.fn(async () => ({
        providerId: 'p1',
        modelId: 'm1',
        isLocal: false,
        instructions: '',
        model: { id: 'm1', contextWindow: 128_000 },
        provider: {
          streamChat: async function* () {
            await hold;
            yield { type: 'done', finishReason: 'stop' };
          },
        },
      })),
    };
    const logger = { setContext: vi.fn(), warn: vi.fn(), info: vi.fn(), error: vi.fn() };
    const bus = {
      open: vi.fn(async () => undefined),
      publish: vi.fn(async () => undefined),
      publishDelta: vi.fn(),
      close: vi.fn(),
    };
    const runner = new AgentRunnerService(
      repo as unknown as AssistantRepository,
      settings as never,
      { resolveEnabled: vi.fn(async () => []) } as never,
      {} as never,
      {} as never,
      { promptLines: vi.fn(async () => []), port: vi.fn() } as never,
      { buildHistory: vi.fn(async () => ({ prior: [], rows: [], checkpoint: null })) } as never,
      bus as unknown as RunBusService,
      new RunCompletionNotifier(logger as unknown as PinoLogger),
      logger as unknown as PinoLogger,
    );

    await runner.onModuleInit();
    expect(repo.recoverRunningRuns).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalled();

    runner.start(params);
    await vi.waitFor(() => expect(runner.isActive(params.runId)).toBe(true));
    expect(runner.activeRunsForUser(params.userId)).toBe(1);
    expect(runner.isUserOverRunLimit(params.userId)).toBe(false);
    expect(MAX_ACTIVE_RUNS_PER_USER).toBe(3);

    expect(runner.cancelBySession(params.sessionId)).toBe(1);
    runner.onModuleDestroy();
    releaseStream();
    await vi.waitFor(() => expect(runner.isActive(params.runId)).toBe(false));
  });

  it('claimQueuedRunToRunning=false: уже отменённый прогон не запускает LLM', async () => {
    const { runner, bus, fake, requests } = build([
      [
        { type: 'text.delta', text: 'Не должно отправиться' },
        { type: 'done', finishReason: 'stop' },
      ],
    ]);
    (fake.repo as unknown as Record<string, unknown>).claimQueuedRunToRunning = vi.fn(
      async () => false,
    );
    const done = drain(bus);
    runner.start(params);
    await done;
    expect(requests).toHaveLength(0);
  });

  it('AssistantContinuationService.cancelBySession отменяет резерв и закрывает SSE-канал', async () => {
    const repo = {
      findActionBatch: vi.fn(async () => ({
        id: 'b1',
        messageId: 'm1',
        sessionId: 's1',
        runId: 'r0',
        userId: 'u1',
        state: 'open',
        continuationRunId: null,
      })),
      countActionsByMessage: vi.fn(async () => ({ total: 1, pending: 0 })),
      createRun: vi.fn(async () => undefined),
      claimBatchContinuation: vi.fn(async () => true),
      cancelQueuedRun: vi.fn(async () => true),
    };
    const runner = { isSessionActive: vi.fn(() => true), start: vi.fn() };
    const bus = { publish: vi.fn(async () => undefined), close: vi.fn() };
    const contLogger = { setContext: vi.fn(), warn: vi.fn(), info: vi.fn(), error: vi.fn() };
    const continuation = new AssistantContinuationService(
      repo as unknown as AssistantRepository,
      runner as unknown as AgentRunnerService,
      { enabledModules: vi.fn(async () => ['tasks']) } as never,
      new RunCompletionNotifier(contLogger as unknown as PinoLogger),
      contLogger as unknown as PinoLogger,
      undefined,
      undefined,
      bus as unknown as RunBusService,
    );

    const reservedRunId = await continuation.afterDecision(
      { id: 'u1', email: 'u@nodus.by', displayName: 'U', permissions: ['assistant.use'] },
      'Bearer tok',
      'm1',
    );
    expect(reservedRunId).toBeTruthy();
    expect(continuation.hasPendingResume('s1')).toBe(true);

    await continuation.cancelBySession('s1');
    expect(continuation.hasPendingResume('s1')).toBe(false);
    expect(repo.cancelQueuedRun).toHaveBeenCalledWith(reservedRunId);
    expect(bus.publish).toHaveBeenCalledWith(reservedRunId, 'run.cancelled', { workMs: null });
    expect(bus.close).toHaveBeenCalledWith(reservedRunId);
  });
});
