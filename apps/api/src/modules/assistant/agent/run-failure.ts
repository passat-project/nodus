import type { PinoLogger } from 'nestjs-pino';
import { ErrorCode } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import type { AssistantRepository } from '../assistant.repository.js';
import { LlmProviderError } from '../providers/llm-provider.port.js';
import type { RunBusService } from '../run-bus.service.js';
import { redactProviderSecret } from '../providers/provider-http.helpers.js';

/**
 * Терминальный сбой прогона (#893/#916): выбор кода для интерфейса,
 * сохранение частичного текста и событие журнала. Вынесено из
 * `agent-runner.service.ts` по I5; цикл отвечает за порядок шагов, а
 * «как закончился прогон» — отдельная ответственность.
 */

/** Активный прогон: отмена и таймаут различаются причиной. */
export interface ActiveRun {
  controller: AbortController;
  reason: 'user' | 'timeout' | null;
  /** Сессия нужна завершению прогона: отложенное продолжение (#916). */
  sessionId: string;
  /** Владелец прогона — для немедленной остановки при деактивации/отзыве прав (SEC-16). */
  userId: string;
  /** Фаза прогона: ответ модели или cache-safe сжатие после него (#1489). */
  phase: 'answering' | 'compacting';
}

/** Ошибка прогона с кодом для интерфейса (лимит шагов и подобные). */
export class AssistantRunError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly retryable = true,
  ) {
    super(message);
    this.name = 'AssistantRunError';
  }
}

export function abortReason(active: ActiveRun): Error {
  return new AssistantRunError(
    active.reason === 'timeout' ? 'timeout' : 'cancelled',
    active.reason === 'timeout' ? 'Прогон превысил время' : 'Прогон остановлен',
  );
}

/** Единая точка фиксации сбоя: статус прогона, частичный текст, событие. */
export async function failRun(input: {
  repo: AssistantRepository;
  bus: RunBusService;
  logger: PinoLogger;
  runId: string;
  active: ActiveRun;
  error: unknown;
  messageId: string | null;
  text: string;
  reasoning: string;
  inputTokens: number | null;
  outputTokens: number | null;
  /** Старт прогона: длительность работы до сбоя/остановки (#1422). */
  startedAt: Date | null;
}): Promise<void> {
  const { repo, bus, logger, runId, active, error } = input;
  const aborted = active.controller.signal.aborted;
  // Отмена пользователем определяется только состоянием контроллера прогона:
  // сетевой AbortError/TimeoutError от внешнего запроса не считается отменой сотрудника.
  const cancelled = aborted && active.reason === 'user';
  const timedOut = aborted && active.reason === 'timeout';

  let code: string;
  let message: string;
  let retryable = true;
  if (cancelled && !timedOut) {
    code = 'cancelled';
    message = 'Прогон остановлен сотрудником';
    retryable = false;
  } else if (timedOut) {
    code = 'timeout';
    message = 'Прогон превысил допустимое время и остановлен';
  } else if (error instanceof AssistantRunError) {
    code = error.code;
    message = redactProviderSecret(error.message);
    retryable = error.retryable;
  } else if (error instanceof LlmProviderError) {
    code = error.code;
    message = redactProviderSecret(error.message);
    // Диагностика: код уходит в UI, причина — в лог (наружу тело не отдаём).
    logger.warn({ err: error, runId, code }, 'Provider call failed');
  } else if (error instanceof DomainException) {
    code = error.code === ErrorCode.ASSISTANT_PROVIDER_NOT_CONFIGURED ? 'no_provider' : 'internal';
    message = redactProviderSecret(error.message);
  } else {
    code = 'internal';
    message = 'Внутренняя ошибка ассистента';
    logger.error({ err: error, runId }, 'Agent run failed');
  }

  // Длительность хода работы у остановленного и упавшего прогона: лента
  // показывает её вживую, история — из отметок прогона (#1422). Одна формула.
  const finishedAt = new Date();
  const workMs = input.startedAt
    ? Math.max(0, finishedAt.getTime() - input.startedAt.getTime())
    : null;

  const applyTerminalRun = (patch: {
    status: string;
    finishedAt: Date;
    inputTokens?: number | null;
    outputTokens?: number | null;
    errorCode?: string | null;
    errorMessage?: string | null;
  }): Promise<boolean> =>
    typeof repo.finishRunIfActive === 'function'
      ? repo.finishRunIfActive(runId, patch)
      : repo.updateRun(runId, patch).then(() => true);

  if (cancelled && !timedOut) {
    if (input.messageId) {
      await repo
        .finishMessage(input.messageId, {
          text: input.text,
          reasoning: input.reasoning || null,
          errorCode: null,
        })
        .catch((err: unknown) => {
          logger.error({ err, runId }, 'Не удалось сохранить сообщение отменённого прогона');
        });
    }
    const updated = await applyTerminalRun({
      status: 'cancelled',
      finishedAt,
      inputTokens: input.inputTokens,
      outputTokens: input.outputTokens,
    }).catch((err: unknown) => {
      logger.error({ err, runId }, 'Не удалось обновить статус отменённого прогона');
      return true;
    });
    if (updated) {
      await bus.publish(runId, 'run.cancelled', { workMs }).catch((err: unknown) => {
        logger.error({ err, runId }, 'Не удалось опубликовать run.cancelled');
      });
    }
    return;
  }

  if (input.messageId) {
    await repo
      .finishMessage(input.messageId, {
        text: input.text,
        reasoning: input.reasoning || null,
        errorCode: code,
      })
      .catch((err: unknown) => {
        logger.error({ err, runId }, 'Не удалось сохранить сообщение упавшего прогона');
      });
  }
  const updated = await applyTerminalRun({
    status: 'failed',
    finishedAt,
    inputTokens: input.inputTokens,
    outputTokens: input.outputTokens,
    errorCode: code,
    errorMessage: message,
  }).catch((err: unknown) => {
    logger.error({ err, runId }, 'Не удалось обновить статус упавшего прогона');
    return true;
  });
  if (updated) {
    await bus
      .publish(runId, 'run.error', { code, message, retryable, workMs })
      .catch((err: unknown) => {
        logger.error({ err, runId }, 'Не удалось опубликовать run.error');
      });
  }
}

/** Создаёт дескриптор активного прогона с новым `AbortController`. */
export function createActiveRun(sessionId: string, userId: string): ActiveRun {
  return {
    controller: new AbortController(),
    reason: null,
    sessionId,
    userId,
    phase: 'answering',
  };
}

/** Отказ запуска при превышении потолка одновременных прогонов ассистента (#1431). */
export async function failOverloadedRun(
  repo: AssistantRepository,
  bus: RunBusService,
  logger: PinoLogger,
  runId: string,
  active: ActiveRun,
  activeCount: number,
): Promise<void> {
  logger.warn({ runId, activeCount }, 'Превышен потолок одновременных прогонов ассистента');
  await failRun({
    repo,
    bus,
    logger,
    runId,
    active,
    error: new AssistantRunError(
      'overload',
      'Слишком много одновременных запросов к ассистенту, повторите попытку чуть позже',
      true,
    ),
    messageId: null,
    text: '',
    reasoning: '',
    inputTokens: null,
    outputTokens: null,
    startedAt: null,
  });
}
