import type { OnModuleDestroy } from '@nestjs/common';

import type { AiSearchPriorityGatePort } from '../ports/ai-search-priority-gate.port.js';

/** Защитное окно после завершения интерактивного поиска, пока фон не стартует новый батч (мс). */
export const DEFAULT_INTERACTIVE_COOLDOWN_MS = 2_000;

/** Запись ждущего фонового вызова в очереди шлюза приоритетов. */
interface BackgroundWaiter {
  /** Разблокирует ожидающий фоновый микро-батч. */
  release: () => void;
}

/** Преобразует причину отмены `AbortSignal` в ошибку для проброса вызывающей стороне. */
function toAbortError(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('Операция отменена', 'AbortError');
}

/**
 * In-process шлюз приоритета доступа к локальной GPU (#1262):
 * - Интерактивные вызовы (`runInteractive`) поддерживают вложенность и параллелизм
 *   через счётчик `activeInteractive` (реентерабельно для `SearchSemanticService → embedQuery`).
 * - После завершения последнего активного интерактивного запроса удерживает окно `cooldownMs`,
 *   чтобы GPU спокойно отработал уточняющий запрос пользователя без немедленного захвата фоном.
 * - Фоновые микро-батчи (`waitForBackgroundTurn`) пропускаются мгновенно при простое GPU и
 *   корректно прерываются по `AbortSignal` без утечки слушателей.
 */
export class AiSearchPriorityGate implements AiSearchPriorityGatePort, OnModuleDestroy {
  private activeInteractive = 0;
  private cooldownUntil = 0;
  private cooldownTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly waiters = new Set<BackgroundWaiter>();

  constructor(
    private readonly cooldownMs: number = DEFAULT_INTERACTIVE_COOLDOWN_MS,
    private readonly now: () => number = () => Date.now(),
  ) {}

  isInteractiveBusy(): boolean {
    if (this.activeInteractive > 0) return true;
    return this.cooldownUntil > this.now();
  }

  async runInteractive<T>(work: () => Promise<T>): Promise<T> {
    this.activeInteractive += 1;
    this.clearCooldownTimer();
    this.cooldownUntil = 0;
    try {
      return await work();
    } finally {
      this.activeInteractive = Math.max(0, this.activeInteractive - 1);
      if (this.activeInteractive === 0) {
        if (this.cooldownMs > 0) {
          this.cooldownUntil = this.now() + this.cooldownMs;
          this.scheduleCooldownRelease(this.cooldownMs);
        } else {
          this.cooldownUntil = 0;
          this.flushWaiters();
        }
      }
    }
  }

  async waitForBackgroundTurn(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      throw toAbortError(signal);
    }
    if (!this.isInteractiveBusy()) {
      return;
    }

    await new Promise<void>((resolve, reject) => {
      const cleanup = (): void => {
        this.waiters.delete(waiter);
        signal?.removeEventListener('abort', onAbort);
      };
      const onAbort = (): void => {
        cleanup();
        reject(toAbortError(signal!));
      };
      const waiter: BackgroundWaiter = {
        release: (): void => {
          cleanup();
          resolve();
        },
      };

      this.waiters.add(waiter);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  onModuleDestroy(): void {
    this.clearCooldownTimer();
    this.activeInteractive = 0;
    this.cooldownUntil = 0;
    this.flushWaiters();
  }

  /** Планирует однократный таймер окончания защитного окна cooldown с `.unref()`. */
  private scheduleCooldownRelease(delayMs: number): void {
    this.clearCooldownTimer();
    const timer = setTimeout(() => {
      this.cooldownTimer = null;
      if (this.activeInteractive > 0) return;
      // Защита от раннего срабатывания таймера ОС (1–2 мс jitter): дожидаемся остаток окна.
      const remaining = this.cooldownUntil - this.now();
      if (remaining > 0) {
        this.scheduleCooldownRelease(remaining);
        return;
      }
      this.cooldownUntil = 0;
      this.flushWaiters();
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

  /** Освобождает все фоновые микро-батчи, ожидавшие завершения интерактивной фазы. */
  private flushWaiters(): void {
    const snapshot = [...this.waiters];
    this.waiters.clear();
    for (const waiter of snapshot) {
      waiter.release();
    }
  }
}
