import { ASSISTANT_LIMITS } from '@nodus/contracts';

import type { LandingReason } from './loop-guard.js';

/**
 * Мелкие помощники агентного цикла (#893, #899): паузы повтора провайдера,
 * причина сокетного сбоя, аргументы вызова, обрезка превью, учёт токенов
 * и выбор причины мягкой посадки. Вынесены из `agent-runner.service.ts`, чтобы
 * цикл оставался одной связной машиной состояний и не упирался в лимит I5.
 */

/** Определяет, пора ли остановить цикл инструментов и перейти к мягкой посадке (#1562, #1855). */
export function resolveStepLandingReason(params: {
  authExpired?: boolean;
  shouldStopForLoop: boolean;
  inputTokens: number | null;
  step: number;
  nowMs: number;
  softDeadlineMs: number;
}): LandingReason | null {
  if (params.authExpired) return 'auth_expired';
  if (params.shouldStopForLoop) return 'loop';
  const envBudget = Number(process.env.ASSISTANT_MAX_INPUT_TOKENS_PER_RUN);
  const maxInputTokens =
    Number.isFinite(envBudget) && envBudget >= 50_000
      ? envBudget
      : ASSISTANT_LIMITS.maxInputTokensPerRun;
  if (params.inputTokens !== null && params.inputTokens >= maxInputTokens) return 'token_budget';
  if (params.step >= ASSISTANT_LIMITS.maxSteps) return 'max_steps';
  if (params.nowMs >= params.softDeadlineMs) return 'time_budget';
  return null;
}

/** Паузы перед повтором провайдера: две попытки после первой (всего три). */
export const PROVIDER_RETRY_DELAYS_MS: readonly number[] = [400, 1200];

/** Причина сокетного сбоя строкой для лога: дефолтный `stdSerializers.err` pino отбрасывает `cause.code`. */
export function describeCause(error: unknown): string | undefined {
  const cause = error instanceof Error ? error.cause : undefined;
  if (!(cause instanceof Error)) return undefined;
  const code = (cause as NodeJS.ErrnoException).code;
  return code ? `${code}: ${cause.message}` : cause.message;
}

export function isAbortError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === 'AbortError' || error.name === 'TimeoutError' || /aborted/i.test(error.message))
  );
}

export function addTokens(current: number | null, delta: number | null): number | null {
  if (delta === null) return current;
  return (current ?? 0) + delta;
}

/** Аргументы вызова: строку JSON от модели разбираем молча (мусор → пусто). */
export function parseArgs(raw: string): unknown {
  if (!raw) return {};
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return {};
  }
}

/** Краткий результат для карточки в ленте (полный текст — только модели).
 * Переводы строк СОХРАНЯЮТСЯ: свёрнутая строка вызова вывода не показывает
 * вовсе, а раскрытая показывает список построчно, а не одной простынёй.
 */
export function clipPreview(text: string): string {
  const lines = text.split('\n').map((line) => line.replace(/[ \t]+/g, ' ').trimEnd());
  const clipped = lines.slice(0, 12).join('\n').trim();
  return clipped.length > 600 ? `${clipped.slice(0, 600).trimEnd()}…` : clipped;
}

/**
 * Превью для результатов, текст которых — персональные данные (#922,
 * ADR-0050): в журнал `assistant_tool_calls.result_preview` и события
 * прогона уходит ТОЛЬКО первая строка (шапка файла), а не содержимое
 * документа. Полный текст видит лишь модель в рамках прогона.
 */
export function clipSafePreview(text: string): string {
  const [header = ''] = text.split('\n', 1);
  return clipPreview(header).slice(0, 240);
}
