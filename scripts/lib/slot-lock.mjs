// Межпроцессная и меж-worktree очередь слотов поверх `acquireFileLock` (#1986).
// Ограничивает число одновременно бегущих тяжёлых `turbo test:coverage` на dev-ПК,
// чтобы параллельные сессии не дрались за CPU/диск и не ловили каскадные таймауты.

import { join } from 'node:path';

import { acquireFileLock } from './fs-lock.mjs';

/** Безопасный дефолт одновременных тяжёлых прогонов `test:coverage` на одном ПК. */
export const DEFAULT_GATE_MAX_SLOTS = 2;

/** Верхний предел ручного переопределения `NODUS_GATE_MAX_SLOTS`. */
const MAX_OVERRIDE_GATE_SLOTS = 8;

/** Пауза между проверками освобождения слота (мс). */
const DEFAULT_POLL_MS = 2000;

/** Максимальное ожидание свободного слота, чтобы зависший запуск не висел вечно (мс). */
const DEFAULT_MAX_WAIT_MS = 45 * 60_000;

/** Периодичность повторного сообщения об ожидании в очереди (мс). */
const DEFAULT_WAIT_LOG_INTERVAL_MS = 60_000;

/**
 * Читает лимит параллельных слотов тяжёлого `gate:verify` из `NODUS_GATE_MAX_SLOTS`.
 * Допустимы целые значения 1..8; пустое или некорректное значение даёт дефолт `2`.
 */
export function resolveGateMaxSlots(env = process.env) {
  const raw = env?.NODUS_GATE_MAX_SLOTS;
  if (raw !== undefined && String(raw).trim() !== '') {
    const parsed = Number(raw);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= MAX_OVERRIDE_GATE_SLOTS) {
      return parsed;
    }
  }
  return DEFAULT_GATE_MAX_SLOTS;
}

/** Пауза выполнения в async-очереди слотов. */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Пытается захватить один из `maxSlots` файловых слотов в каталоге `lockDir`.
 * При занятости всех слотов ждёт освобождения, периодически вызывая `onWait`.
 * Возвращает `{ slot, waitedMs, release }`, где `release()` безопасно идемпотентна.
 */
export async function acquireSlotLock(
  lockDir,
  {
    maxSlots = DEFAULT_GATE_MAX_SLOTS,
    pollMs = DEFAULT_POLL_MS,
    staleMs = 2 * 60 * 60_000,
    maxWaitMs = DEFAULT_MAX_WAIT_MS,
    waitLogIntervalMs = DEFAULT_WAIT_LOG_INTERVAL_MS,
    label = 'test:coverage',
    onWait = null,
  } = {},
) {
  const safeSlots = Number.isFinite(maxSlots)
    ? Math.max(1, Math.min(MAX_OVERRIDE_GATE_SLOTS, Math.trunc(maxSlots)))
    : DEFAULT_GATE_MAX_SLOTS;
  const startedAt = Date.now();
  let lastLogAt = 0;

  while (true) {
    let lastError = null;
    for (let slot = 0; slot < safeSlots; slot += 1) {
      const lockPath = join(lockDir, `slot-${slot}.lock`);
      try {
        const release = acquireFileLock(lockPath, {
          staleMs,
          label: `${label} (слот ${slot + 1}/${safeSlots})`,
        });
        return { slot, maxSlots: safeSlots, waitedMs: Date.now() - startedAt, release };
      } catch (error) {
        // EEXIST оборачивается `acquireFileLock` в сообщение «уже выполняется»;
        // настоящие ошибки ФС (EACCES/ENOSPC) пробрасываем сразу, не ждём таймаут.
        if (error?.cause?.code === 'EEXIST') {
          lastError = error;
          continue;
        }
        throw error;
      }
    }

    const waitedMs = Date.now() - startedAt;
    if (waitedMs >= maxWaitMs) {
      throw new Error(
        `Превышено ожидание свободного слота для ${label} (${Math.round(waitedMs / 1000)} с, лимит ${safeSlots}): ${lastError?.message ?? 'все слоты заняты'}`,
        { cause: lastError ?? undefined },
      );
    }

    if (
      typeof onWait === 'function' &&
      (lastLogAt === 0 || Date.now() - lastLogAt >= waitLogIntervalMs)
    ) {
      lastLogAt = Date.now();
      onWait({ maxSlots: safeSlots, waitedMs });
    }
    await sleep(pollMs);
  }
}

/**
 * Выполняет async-операцию `fn` под защитой слота очереди `slotsDir` (#1986).
 * Выводит лог ожидания, снимает слот при `SIGINT`/`SIGTERM` и гарантирует освобождение в `finally`.
 */
export async function withSlotLock(slotsDir, label, fn, { maxSlots = resolveGateMaxSlots() } = {}) {
  if (!slotsDir) return fn();
  const slotLease = await acquireSlotLock(slotsDir, {
    maxSlots,
    label,
    onWait: ({ maxSlots: total, waitedMs }) => {
      const waitedSec = Math.round(waitedMs / 1000);
      console.log(
        `⏳ [${label}] все слоты очереди (${total}/${total}) заняты другими worktree — жду (${waitedSec} с)...`,
      );
    },
  });
  const onSignal = (signal) => {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    slotLease.release();
    // Завершаем процесс с каноническим кодом сигнала: иначе listener подавил бы выход
    // и дальнейшая работа пошла бы уже без удерживаемого слота (#1986).
    process.exit(signal === 'SIGINT' ? 130 : 143);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  if (slotLease.waitedMs >= 1000) {
    console.log(
      `✓ [${label}] получен слот ${slotLease.slot + 1}/${slotLease.maxSlots} (ожидание ${Math.round(slotLease.waitedMs / 1000)} с)`,
    );
  }
  try {
    return await fn();
  } finally {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    slotLease.release();
  }
}
