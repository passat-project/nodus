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
  opts?: { priority?: number };
  priority?: number;
  changePriority?: (opts: { priority: number }) => Promise<void>;
}

/**
 * Защищает постановку задач с детерминированным `jobId` от ловушки BullMQ `removeOnFail` (#1264):
 * - если в Redis лежит старый `failed` (или `completed` при `removeCompleted=true`) джоб с тем же
 *   `jobId`, удаляет его, иначе `queue.add()` молча проигнорирует повторную постановку;
 * - если джоб уже ожидает (`waiting`/`prioritized`/`delayed`), при более высоком запрошенном
 *   приоритете (меньшее число) повышает его через `changePriority` и возвращает `'reused'`;
 * - если джоб выполняется прямо сейчас (`active`), возвращает `'active'`.
 */
export async function prepareJobIdForEnqueue(
  queue: { getJob?: (jobId: string) => Promise<MinimalBullJob | undefined> },
  jobId: string,
  opts?: { priority?: number; removeCompleted?: boolean },
): Promise<PrepareJobOutcome> {
  if (typeof queue.getJob !== 'function') return 'ready';
  const existing = await queue.getJob(jobId);
  if (!existing) return 'ready';

  const state = await existing.getState();
  if (state === 'active') return 'active';

  if (state === 'failed' || (opts?.removeCompleted && state === 'completed')) {
    await existing.remove();
    return 'ready';
  }

  if (state === 'waiting' || state === 'prioritized' || state === 'delayed') {
    if (opts?.priority !== undefined && typeof existing.changePriority === 'function') {
      const rawCurrent = existing.opts?.priority ?? existing.priority;
      // В BullMQ отсутствие приоритета или 0 означает наивысший приоритет — понижать его нельзя (#1264).
      const currentPriority = rawCurrent === undefined || rawCurrent === 0 ? 0 : rawCurrent;
      if (currentPriority > 0 && opts.priority > 0 && opts.priority < currentPriority) {
        await existing.changePriority({ priority: opts.priority }).catch(() => undefined);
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
