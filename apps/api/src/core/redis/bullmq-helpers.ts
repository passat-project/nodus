/** Возвращает `true`, если фоновые воркеры и поллеры отключены (CLI-режим `reindex.ts`, #1264). */
export function isWorkersDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.NODUS_WORKERS_DISABLED?.trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes';
}

/** Исход предварительной проверки существующей BullMQ-задачи по `jobId`. */
export type PrepareJobOutcome = 'ready' | 'active' | 'reused';

/** Минимальный интерфейс задачи BullMQ, достаточный для дедупликации `jobId` (совместим с union-очередями). */
interface MinimalBullJob {
  getState(): Promise<string>;
  remove(): Promise<void>;
  opts?: { priority?: number; delay?: number };
  priority?: number;
  delay?: number;
  timestamp?: number;
  attemptsMade?: number;
  changePriority?: (opts: { priority: number }) => Promise<void>;
  changeDelay?: (delay: number) => Promise<void>;
}

/**
 * Защищает постановку задач с детерминированным `jobId` от ловушки BullMQ `removeOnFail` (#1264, #1269):
 * - удаляет старый `failed` (или `completed`) джоб с тем же `jobId`, обрабатывая гонку пересоздания;
 * - для ожидающего джоба повышает приоритет (читает актуальный `existing.priority`, не устаревший `opts.priority`);
 * - для `delayed`-джоба (только на 1-й попытке `attemptsMade === 0`, чтобы не ломать exponential backoff)
 *   сокращает задержку через `changeDelay`, а при ошибке перепроверяет `getState()` (гонка `delayed → active`);
 * - если джоб выполняется прямо сейчас (`active`), возвращает `'active'`.
 */
export async function prepareJobIdForEnqueue(
  queue: { getJob?: (jobId: string) => Promise<MinimalBullJob | undefined> },
  jobId: string,
  opts?: { priority?: number; removeCompleted?: boolean; shortenDelayMs?: number },
): Promise<PrepareJobOutcome> {
  if (typeof queue.getJob !== 'function') return 'ready';
  const existing = await queue.getJob(jobId);
  if (!existing) return 'ready';

  const state = await existing.getState();
  if (state === 'active') return 'active';

  if (state === 'failed' || (opts?.removeCompleted && state === 'completed')) {
    try {
      await existing.remove();
      return 'ready';
    } catch {
      const afterRemove = await existing.getState().catch(() => 'unknown');
      return afterRemove === 'active' ? 'active' : 'ready';
    }
  }

  if (state === 'waiting' || state === 'prioritized' || state === 'delayed') {
    if (opts?.priority !== undefined && typeof existing.changePriority === 'function') {
      // BullMQ `changePriority()` обновляет поле `existing.priority`, но НЕ перезаписывает `existing.opts.priority` (#1269).
      const rawCurrent = existing.priority ?? existing.opts?.priority;
      // В BullMQ отсутствие приоритета или 0 означает наивысший приоритет — понижать его нельзя (#1264).
      const currentPriority = rawCurrent === undefined || rawCurrent === 0 ? 0 : rawCurrent;
      if (currentPriority > 0 && opts.priority >= 0 && opts.priority < currentPriority) {
        await existing.changePriority({ priority: opts.priority }).catch(() => undefined);
      }
    }
    // Ускоряем отложенный джоб (debounce 2 мин → 5 с) только на первичной попытке, не сбивая backoff-ретраи.
    if (
      state === 'delayed' &&
      (existing.attemptsMade ?? 0) === 0 &&
      opts?.shortenDelayMs !== undefined &&
      opts.shortenDelayMs >= 0 &&
      typeof existing.changeDelay === 'function'
    ) {
      const configuredDelay = existing.delay ?? existing.opts?.delay ?? 0;
      // Учитываем уже прошедшее время ожидания, чтобы не продлить джоб, которому осталось < shortenDelayMs (#1269).
      const remainingDelayMs =
        typeof existing.timestamp === 'number' &&
        (existing.opts?.delay === undefined || existing.delay === existing.opts.delay)
          ? Math.max(0, existing.timestamp + configuredDelay - Date.now())
          : configuredDelay;
      if (remainingDelayMs > opts.shortenDelayMs) {
        try {
          await existing.changeDelay(opts.shortenDelayMs);
        } catch {
          // Перепроверяем состояние при гонке `delayed → active/waiting/failed/completed` (#1269).
          const afterState = await existing.getState().catch(() => 'unknown');
          if (afterState === 'active') return 'active';
          if (
            afterState === 'waiting' ||
            afterState === 'prioritized' ||
            afterState === 'delayed'
          ) {
            return 'reused';
          }
          if (afterState === 'failed' || (opts?.removeCompleted && afterState === 'completed')) {
            await existing.remove().catch(() => undefined);
          }
          return 'ready';
        }
      }
    }
    return 'reused';
  }

  return 'ready';
}

/**
 * Безопасно дренирует короткий фрагмент тела ошибочного HTTP-ответа `fetch`/`undici` (#1264),
 * чтобы освободить keep-alive сокет в пул и сохранить диагностику сервера в логах.
 */
export async function readErrorBodySnippet(response: Response, maxChars = 300): Promise<string> {
  try {
    const text = await response.text();
    const cleaned = text.replace(/\s+/g, ' ').trim();
    return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars)}…` : cleaned;
  } catch {
    return '';
  }
}
