import { afterEach, describe, expect, it, vi } from 'vitest';

import { AiSearchPriorityGate } from './ai-search-priority.gate.js';

describe('AiSearchPriorityGate (#1262)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('мгновенно пропускает фоновый батч при простое GPU', async () => {
    const gate = new AiSearchPriorityGate(2_000);
    expect(gate.isInteractiveBusy()).toBe(false);
    await expect(gate.waitForBackgroundTurn()).resolves.toBeUndefined();
  });

  it('приостанавливает фоновые вызовы во время runInteractive и удерживает окно cooldown', async () => {
    vi.useFakeTimers();
    const gate = new AiSearchPriorityGate(2_000, () => Date.now());

    let finishInteractive!: () => void;
    const interactiveDone = new Promise<void>((resolve) => {
      finishInteractive = resolve;
    });

    const interactivePromise = gate.runInteractive(async () => {
      await interactiveDone;
      return 'ok';
    });

    expect(gate.isInteractiveBusy()).toBe(true);

    let backgroundResumed = false;
    const bgPromise = gate.waitForBackgroundTurn().then(() => {
      backgroundResumed = true;
    });

    await vi.advanceTimersByTimeAsync(500);
    expect(backgroundResumed).toBe(false);

    // Завершаем интерактивный запрос: фон всё ещё ждёт 2-секундный cooldown.
    finishInteractive();
    await expect(interactivePromise).resolves.toBe('ok');
    expect(gate.isInteractiveBusy()).toBe(true);

    await vi.advanceTimersByTimeAsync(1_999);
    expect(backgroundResumed).toBe(false);

    // По истечении cooldown фон автоматически просыпается.
    await vi.advanceTimersByTimeAsync(1);
    await bgPromise;
    expect(backgroundResumed).toBe(true);
    expect(gate.isInteractiveBusy()).toBe(false);
  });

  it('корректно обрабатывает вложенные и перекрывающиеся интерактивные запросы и сброс cooldown', async () => {
    vi.useFakeTimers();
    const gate = new AiSearchPriorityGate(1_000, () => Date.now());

    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    const first = gate.runInteractive(
      () => new Promise<void>((resolve) => (releaseFirst = resolve)),
    );
    const second = gate.runInteractive(
      () => new Promise<void>((resolve) => (releaseSecond = resolve)),
    );

    let bgDone = false;
    const bg = gate.waitForBackgroundTurn().then(() => {
      bgDone = true;
    });

    releaseFirst();
    await first;
    // Второй запрос ещё активен — cooldown даже не начинался.
    await vi.advanceTimersByTimeAsync(5_000);
    expect(bgDone).toBe(false);
    expect(gate.isInteractiveBusy()).toBe(true);

    releaseSecond();
    await second;
    // За 500 мс до конца cooldown приходит новый интерактивный запрос — таймер перезапускается.
    await vi.advanceTimersByTimeAsync(500);
    expect(bgDone).toBe(false);

    await gate.runInteractive(async () => 'quick');
    await vi.advanceTimersByTimeAsync(900);
    expect(bgDone).toBe(false);

    await vi.advanceTimersByTimeAsync(100);
    await bg;
    expect(bgDone).toBe(true);
  });

  it('гарантированно освобождает слот сразу без cooldown при ошибке или отмене runInteractive', async () => {
    vi.useFakeTimers();
    const gate = new AiSearchPriorityGate(5_000, () => Date.now());
    let bgDone = false;

    const failed = gate.runInteractive(async () => {
      const bg = gate.waitForBackgroundTurn().then(() => {
        bgDone = true;
      });
      void bg;
      throw new Error('reranker boom');
    });

    await expect(failed).rejects.toThrow('reranker boom');
    await Promise.resolve();
    // При ошибке/отмене защитный 5-секундный cooldown не запускается — фон продолжает сразу.
    expect(gate.isInteractiveBusy()).toBe(false);
    expect(bgDone).toBe(true);
  });

  it('гарантированно пропускает фоновый шаг по anti-starvation порогу при непрерывных интерактивных запросах', async () => {
    vi.useFakeTimers();
    const gate = new AiSearchPriorityGate(2_000, () => Date.now(), 5_000);

    let finishInteractive!: () => void;
    const interactive = gate.runInteractive(
      () => new Promise<void>((resolve) => (finishInteractive = resolve)),
    );

    let bgResumed = false;
    const bg = gate.waitForBackgroundTurn().then(() => {
      bgResumed = true;
    });

    await vi.advanceTimersByTimeAsync(4_999);
    expect(bgResumed).toBe(false);

    // По достижении maxBackgroundWaitMs фон пропускается на один микро-батч даже при активном interactive.
    await vi.advanceTimersByTimeAsync(1);
    await bg;
    expect(bgResumed).toBe(true);

    finishInteractive();
    await interactive;
    gate.onModuleDestroy();
  });

  it('не запускает новый cooldown, если onModuleDestroy() вызван во время активного runInteractive', async () => {
    vi.useFakeTimers();
    const gate = new AiSearchPriorityGate(5_000, () => Date.now());

    let finishInteractive!: () => void;
    const interactive = gate.runInteractive(
      () => new Promise<string>((resolve) => (finishInteractive = () => resolve('done'))),
    );

    const waiting = gate.waitForBackgroundTurn();
    gate.onModuleDestroy();
    await expect(waiting).resolves.toBeUndefined();

    // После разрушения модуля завершение «висящего» интерактивного запроса не должно возвращать busy/cooldown.
    finishInteractive();
    await expect(interactive).resolves.toBe('done');
    expect(gate.isInteractiveBusy()).toBe(false);
    await expect(gate.waitForBackgroundTurn()).resolves.toBeUndefined();
  });

  it('дожидается остатка окна cooldown, если системный таймер сработал чуть раньше Date.now()', async () => {
    vi.useFakeTimers();
    let currentTime = 10_000;
    const gate = new AiSearchPriorityGate(1_000, () => currentTime);

    await gate.runInteractive(async () => undefined);
    let bgDone = false;
    const bg = gate.waitForBackgroundTurn().then(() => {
      bgDone = true;
    });

    // Имитируем clock jitter: таймер сработал через 1000 мс, но часы показали на 2 мс меньше.
    currentTime = 10_998;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(bgDone).toBe(false);

    // Через оставшиеся 2 мс повторный таймер освобождает фон.
    currentTime = 11_000;
    await vi.advanceTimersByTimeAsync(2);
    await bg;
    expect(bgDone).toBe(true);
  });

  it('немедленно прерывает ожидание фона по AbortSignal (уже отменённому и во время ожидания)', async () => {
    const gate = new AiSearchPriorityGate(5_000);

    const preAborted = new AbortController();
    preAborted.abort(new Error('already-aborted'));
    await expect(gate.waitForBackgroundTurn(preAborted.signal)).rejects.toThrow('already-aborted');

    let finishInteractive!: () => void;
    const interactive = gate.runInteractive(
      () => new Promise<void>((resolve) => (finishInteractive = resolve)),
    );

    const liveController = new AbortController();
    const waitPromise = gate.waitForBackgroundTurn(liveController.signal);
    liveController.abort(new Error('cancelled-mid-wait'));
    await expect(waitPromise).rejects.toThrow('cancelled-mid-wait');

    finishInteractive();
    await interactive;
    gate.onModuleDestroy();
  });

  it('разблокирует все ждущие фоновые запросы при onModuleDestroy()', async () => {
    const gate = new AiSearchPriorityGate(10_000);
    await gate.runInteractive(async () => undefined);
    expect(gate.isInteractiveBusy()).toBe(true);

    const waiting = gate.waitForBackgroundTurn();
    gate.onModuleDestroy();
    await expect(waiting).resolves.toBeUndefined();
    expect(gate.isInteractiveBusy()).toBe(false);
  });

  it('не удерживает cooldown, если shouldCooldown вернул false (деградация/отмена, #1264)', async () => {
    vi.useFakeTimers();
    const gate = new AiSearchPriorityGate(5_000, () => Date.now());
    let bgDone = false;

    const degraded = await gate.runInteractive(
      async () => {
        void gate.waitForBackgroundTurn().then(() => {
          bgDone = true;
        });
        return { degraded: true };
      },
      { shouldCooldown: (res) => !res.degraded },
    );

    expect(degraded).toEqual({ degraded: true });
    await Promise.resolve();
    expect(gate.isInteractiveBusy()).toBe(false);
    expect(bgDone).toBe(true);
  });

  it('соблюдает трёхступенчатый приоритет GPU: user > assistant > background (#1386)', async () => {
    vi.useFakeTimers();
    const gate = new AiSearchPriorityGate(2_000, () => Date.now());
    const order: string[] = [];

    let finishUser!: () => void;
    const userWork = gate.runInteractive(
      () =>
        new Promise<void>((resolve) => {
          order.push('user:start');
          finishUser = () => {
            order.push('user:end');
            resolve();
          };
        }),
      { priority: 'user' },
    );

    let finishAssistant!: () => void;
    const assistantWork = gate.runInteractive(
      () =>
        new Promise<void>((resolve) => {
          order.push('assistant:start');
          finishAssistant = () => {
            order.push('assistant:end');
            resolve();
          };
        }),
      { priority: 'assistant' },
    );

    const bgWork = gate.waitForBackgroundTurn().then(() => {
      order.push('background:start');
    });

    await Promise.resolve();
    expect(order).toEqual(['user:start']);

    // Завершается живой Ctrl+K: ассистент стартует сразу (не ждёт 2с cooldown), а фон всё ещё ждёт.
    finishUser();
    await userWork;
    await Promise.resolve();
    expect(order).toEqual(['user:start', 'user:end', 'assistant:start']);
    expect(gate.isInteractiveBusy()).toBe(true);

    // Ассистент завершается: по умолчанию он не вешает 2с cooldown, поэтому фон сразу продолжает работу.
    finishAssistant();
    await assistantWork;
    await bgWork;
    expect(order).toEqual([
      'user:start',
      'user:end',
      'assistant:start',
      'assistant:end',
      'background:start',
    ]);
    expect(gate.isInteractiveBusy()).toBe(false);
  });

  it('реентерабельность: вложенный runInteractive внутри assistant не эскалирует приоритет и не вешает user-cooldown (#1386)', async () => {
    vi.useFakeTimers();
    const gate = new AiSearchPriorityGate(5_000, () => Date.now());
    let bgDone = false;

    const result = await gate.runInteractive(
      async () => {
        void gate.waitForBackgroundTurn().then(() => {
          bgDone = true;
        });
        // Имитация вложенного embedQuery() без явного priority внутри SearchSemanticService (assistant).
        return gate.runInteractive(async () => 'nested-ok');
      },
      { priority: 'assistant' },
    );

    expect(result).toBe('nested-ok');
    await Promise.resolve();
    expect(gate.isInteractiveBusy()).toBe(false);
    expect(bgDone).toBe(true);
  });

  it('прерывает ожидание assistant в очереди за user по AbortSignal и защищён anti-starvation (#1386)', async () => {
    vi.useFakeTimers();
    const gate = new AiSearchPriorityGate(2_000, () => Date.now(), 20_000, 3_000);

    let finishUser!: () => void;
    const userWork = gate.runInteractive(
      () => new Promise<void>((resolve) => (finishUser = resolve)),
      { priority: 'user' },
    );

    const abortCtrl = new AbortController();
    const abortedAssistant = gate.runInteractive(async () => 'never', {
      priority: 'assistant',
      signal: abortCtrl.signal,
    });
    abortCtrl.abort(new Error('assistant-cancelled'));
    await expect(abortedAssistant).rejects.toThrow('assistant-cancelled');

    // Второй запрос ассистента проходит по anti-starvation через 3_000 мс, даже если user застрял.
    let assistantStarted = false;
    const waitingAssistant = gate.runInteractive(
      async () => {
        assistantStarted = true;
        return 'ok';
      },
      { priority: 'assistant' },
    );
    await vi.advanceTimersByTimeAsync(2_999);
    expect(assistantStarted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(waitingAssistant).resolves.toBe('ok');
    expect(assistantStarted).toBe(true);

    finishUser();
    await userWork;
    gate.onModuleDestroy();
  });
});
