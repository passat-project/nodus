import { AsyncLocalStorage } from 'node:async_hooks';

import type { OnModuleDestroy } from '@nestjs/common';

import type {
  AiSearchInteractivePriority,
  AiSearchPriorityGatePort,
  RunInteractiveOptions,
} from '../ports/ai-search-priority-gate.port.js';

/** Защитное окно после успешного пользовательского поиска (`Ctrl+K`), пока фон не стартует новый батч (мс). */
export const DEFAULT_INTERACTIVE_COOLDOWN_MS = 2_000;

/**
 * Верхний предел ожидания интерактивного вызова ассистента за активным `Ctrl+K` (мс; anti-starvation, #1386):
 * ассистент честно ждёт живого пользователя, но при шквале `Ctrl+K` не замирает навечно.
 */
export const DEFAULT_MAX_ASSISTANT_WAIT_MS = 5_000;

/**
 * Верхний предел ожидания фонового микро-батча (мс; защита anti-starvation):
 * даже при непрерывном потоке интерактивных запросов раз в 20 с фон гарантированно
 * пропустит один короткий микро-батч, чтобы очередь `search-embed` не замерзала.
 */
export const DEFAULT_MAX_BACKGROUND_WAIT_MS = 20_000;

/** Запись ждущего вызова в очереди шлюза приоритетов. */
interface GateWaiter {
  /** Разблокирует ожидающий вызов. */
  release: () => void;
}

/** Преобразует причину отмены `AbortSignal` в ошибку для проброса вызывающей стороне. */
function toAbortError(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('Операция отменена', 'AbortError');
}

/**
 * In-process шлюз трёхступенчатого приоритета доступа к локальной GPU (#1262, #1386):
 * 1. `'user'` (высший) — живой `Ctrl+K`: выполняется сразу, удерживает защитный cooldown для фона;
 * 2. `'assistant'` (средний) — `tools.search` и RAG ассистента: уступает активному `'user'`,
 *    строго обгоняет `background`, не вешает лишний cooldown на фоновый бэкфилл;
 * 3. `background` (низший) — `waitForBackgroundTurn` ждёт завершения `user`, `assistant` и cooldown.
 *
 * Реентерабельность (`SearchSemanticService → embedQuery`) обеспечивается через `AsyncLocalStorage`:
 * вложенный вызов внутри уже открытого `runInteractive` наследует внешний приоритет,
 * не встаёт в очередь за самим собой и не эскалирует `assistant` до `user`.
 */
export class AiSearchPriorityGate implements AiSearchPriorityGatePort, OnModuleDestroy {
  private readonly scope = new AsyncLocalStorage<AiSearchInteractivePriority>();
  private activeUser = 0;
  private activeAssistant = 0;
  private cooldownUntil = 0;
  private cooldownTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;
  private readonly assistantWaiters = new Set<GateWaiter>();
  private readonly backgroundWaiters = new Set<GateWaiter>();

  constructor(
    private readonly cooldownMs: number = DEFAULT_INTERACTIVE_COOLDOWN_MS,
    private readonly now: () => number = () => Date.now(),
    private readonly maxBackgroundWaitMs: number = DEFAULT_MAX_BACKGROUND_WAIT_MS,
    private readonly maxAssistantWaitMs: number = DEFAULT_MAX_ASSISTANT_WAIT_MS,
  ) {}

  isInteractiveBusy(): boolean {
    if (this.destroyed) return false;
    if (this.activeUser > 0 || this.activeAssistant > 0) return true;
    return this.cooldownUntil > this.now();
  }

  async runInteractive<T>(work: () => Promise<T>, opts?: RunInteractiveOptions<T>): Promise<T> {
    if (this.destroyed) {
      return work();
    }
    // Вложенный вызов в той же асинхронной ветке наследует приоритет родителя без повторной очереди.
    if (this.scope.getStore() !== undefined) {
      return work();
    }

    const priority: AiSearchInteractivePriority = opts?.priority ?? 'user';
    if (priority === 'assistant') {
      await this.waitForUserIdle(opts?.signal);
      if (this.destroyed) return work();
      return this.runScoped('assistant', work, opts);
    }
    return this.runScoped('user', work, opts);
  }

  async waitForBackgroundTurn(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      throw toAbortError(signal);
    }
    // Реентерабельность (#1386): если фоновый метод (`embedDocuments`) вызван внутри уже
    // открытого интерактивного слота (`user`/`assistant`), пропускаем ожидание без самоблокировки.
    if (this.destroyed || this.scope.getStore() !== undefined || !this.isInteractiveBusy()) {
      return;
    }
    await this.enqueueWaiter(this.backgroundWaiters, this.maxBackgroundWaitMs, signal);
  }

  onModuleDestroy(): void {
    this.destroyed = true;
    this.clearCooldownTimer();
    this.activeUser = 0;
    this.activeAssistant = 0;
    this.cooldownUntil = 0;
    this.flushWaiters(this.assistantWaiters);
    this.flushWaiters(this.backgroundWaiters);
  }

  /** Выполняет работу в активном слоте указанного приоритета и управляет очередями/cooldown при выходе. */
  private async runScoped<T>(
    priority: AiSearchInteractivePriority,
    work: () => Promise<T>,
    opts?: RunInteractiveOptions<T>,
  ): Promise<T> {
    if (priority === 'user') this.activeUser += 1;
    else this.activeAssistant += 1;
    this.clearCooldownTimer();
    this.cooldownUntil = 0;
    let applyCooldown = false;
    try {
      const result = await this.scope.run(priority, work);
      const defaultCooldown = priority === 'user';
      applyCooldown = opts?.shouldCooldown ? opts.shouldCooldown(result) : defaultCooldown;
      return result;
    } finally {
      if (priority === 'user') this.activeUser = Math.max(0, this.activeUser - 1);
      else this.activeAssistant = Math.max(0, this.activeAssistant - 1);

      if (this.destroyed) {
        this.cooldownUntil = 0;
        this.clearCooldownTimer();
        this.flushWaiters(this.assistantWaiters);
        this.flushWaiters(this.backgroundWaiters);
      } else {
        // Как только освободился пользовательский контур, сразу пропускаем ждущие запросы ассистента.
        if (this.activeUser === 0 && this.assistantWaiters.size > 0) {
          this.flushWaiters(this.assistantWaiters);
        }
        if (this.activeUser === 0 && this.activeAssistant === 0) {
          if (applyCooldown && this.cooldownMs > 0) {
            this.cooldownUntil = this.now() + this.cooldownMs;
            this.scheduleCooldownRelease(this.cooldownMs);
          } else {
            this.cooldownUntil = 0;
            this.flushWaiters(this.backgroundWaiters);
          }
        }
      }
    }
  }

  /** Приостанавливает запрос ассистента, пока на GPU идёт живой поиск сотрудника (`activeUser > 0`). */
  private async waitForUserIdle(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      throw toAbortError(signal);
    }
    if (this.destroyed || this.activeUser === 0) {
      return;
    }
    await this.enqueueWaiter(this.assistantWaiters, this.maxAssistantWaitMs, signal);
  }

  /** Регистрирует ожидающего в очереди с поддержкой `AbortSignal` и таймера anti-starvation. */
  private async enqueueWaiter(
    queue: Set<GateWaiter>,
    maxWaitMs: number,
    signal?: AbortSignal,
  ): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      let starvationTimer: ReturnType<typeof setTimeout> | null = null;
      const cleanup = (): void => {
        queue.delete(waiter);
        signal?.removeEventListener('abort', onAbort);
        if (starvationTimer !== null) {
          clearTimeout(starvationTimer);
          starvationTimer = null;
        }
      };
      const onAbort = (): void => {
        cleanup();
        reject(toAbortError(signal!));
      };
      const waiter: GateWaiter = {
        release: (): void => {
          cleanup();
          resolve();
        },
      };

      queue.add(waiter);
      signal?.addEventListener('abort', onAbort, { once: true });
      if (maxWaitMs > 0) {
        starvationTimer = setTimeout(() => waiter.release(), maxWaitMs);
        starvationTimer.unref?.();
      }
    });
  }

  /** Планирует однократный таймер окончания защитного окна cooldown с `.unref()`. */
  private scheduleCooldownRelease(delayMs: number): void {
    this.clearCooldownTimer();
    const timer = setTimeout(() => {
      this.cooldownTimer = null;
      if (this.destroyed) {
        this.cooldownUntil = 0;
        this.flushWaiters(this.backgroundWaiters);
        return;
      }
      if (this.activeUser > 0 || this.activeAssistant > 0) return;
      // Защита от раннего срабатывания таймера ОС (1–2 мс jitter): дожидаемся остаток окна.
      const remaining = this.cooldownUntil - this.now();
      if (remaining > 0) {
        this.scheduleCooldownRelease(remaining);
        return;
      }
      this.cooldownUntil = 0;
      this.flushWaiters(this.backgroundWaiters);
    }, delayMs);
    timer.unref?.();
    this.cooldownTimer = timer;
  }

  /** Снимает активный таймер cooldown, если он был запланирован. */
  private clearCooldownTimer(): void {
    if (this.cooldownTimer !== null) {
      clearTimeout(this.cooldownTimer);
      this.cooldownTimer = null;
    }
  }

  /** Освобождает всех ожидающих указанной очереди. */
  private flushWaiters(queue: Set<GateWaiter>): void {
    const snapshot = [...queue];
    queue.clear();
    for (const waiter of snapshot) {
      waiter.release();
    }
  }
}
