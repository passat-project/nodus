import { Injectable, Optional } from '@nestjs/common';
import type { AuthUser } from '@nodus/contracts';
import {
  ASSISTANT_LIMITS,
  ErrorCode,
  TERMINAL_RUN_STATUSES,
  type AssistantRun,
} from '@nodus/contracts';
import { defer, finalize, takeUntil, throwError, timer, type Observable } from 'rxjs';

import { DomainException } from '../../core/errors/domain-exception.js';
import { AgentRunnerService } from './agent/agent-runner.service.js';
import { AssistantContinuationService } from './agent/continuation.service.js';
import { AssistantRepository } from './assistant.repository.js';
import { toRunDto } from './assistant.serializers.js';
import { clampEventSeq, RunBusService, type RunEvent } from './run-bus.service.js';

/** Потолок одновременных SSE-подключений на одного сотрудника. */
const MAX_SSE_STREAMS_PER_USER = 8;

/**
 * Прогоны (ADR-0043 п. 6): статус, поток SSE и отмена. Владение — только
 * свои прогоны; чужой — 404.
 */
@Injectable()
export class AssistantRunsService {
  private readonly activeStreamsByUser = new Map<string, number>();

  constructor(
    private readonly repo: AssistantRepository,
    private readonly bus: RunBusService,
    private readonly runner: AgentRunnerService,
    @Optional() private readonly continuation?: AssistantContinuationService,
  ) {}

  async get(user: AuthUser, runId: string): Promise<AssistantRun> {
    const row = await this.repo.findRun(user.id, runId);
    if (!row) throw DomainException.notFound('Прогон не найден');
    return toRunDto(row);
  }

  /**
   * Поток прогона: восстановление по `Last-Event-ID` + живые события.
   * Прогон чужой или несуществующий — 404 до открытия потока; действует per-user лимит SSE.
   * Инкремент и декремент `activeStreamsByUser` выполняются внутри `defer()`, чтобы обрыв
   * сокета до вызова `.subscribe()` в NestJS не приводил к утечке счётчика.
   */
  async stream(user: AuthUser, runId: string, lastEventId: number): Promise<Observable<RunEvent>> {
    const row = await this.repo.findRun(user.id, runId);
    if (!row) throw DomainException.notFound('Прогон не найден');
    const currentStreams = this.activeStreamsByUser.get(user.id) ?? 0;
    if (currentStreams >= MAX_SSE_STREAMS_PER_USER) {
      throw new DomainException(
        ErrorCode.RATE_LIMITED,
        'Слишком много открытых потоков ассистента — закройте лишние вкладки',
      );
    }
    const status = toRunDto(row).status;
    const safeLastEventId = clampEventSeq(lastEventId);
    const terminal = TERMINAL_RUN_STATUSES.includes(status);
    return defer(() => {
      const liveStreams = this.activeStreamsByUser.get(user.id) ?? 0;
      if (liveStreams >= MAX_SSE_STREAMS_PER_USER) {
        return throwError(
          () =>
            new DomainException(
              ErrorCode.RATE_LIMITED,
              'Слишком много открытых потоков ассистента — закройте лишние вкладки',
            ),
        );
      }
      this.activeStreamsByUser.set(user.id, liveStreams + 1);
      return this.bus.stream(runId, safeLastEventId, { terminal }).pipe(
        takeUntil(timer((ASSISTANT_LIMITS.maxRunSeconds + 90) * 1_000)),
        finalize(() => {
          const next = (this.activeStreamsByUser.get(user.id) ?? 1) - 1;
          if (next <= 0) this.activeStreamsByUser.delete(user.id);
          else this.activeStreamsByUser.set(user.id, next);
        }),
      );
    });
  }

  /**
   * Отмена: всегда сигнализирует `runner.cancel(runId)`, синхронно снимает
   * `pendingResumes` и атомарно отменяет только нетерминальный прогон без дублей `run.cancelled`.
   */
  async cancel(user: AuthUser, runId: string): Promise<AssistantRun> {
    const row = await this.repo.findRun(user.id, runId);
    if (!row) throw DomainException.notFound('Прогон не найден');
    if (TERMINAL_RUN_STATUSES.includes(toRunDto(row).status)) {
      throw new DomainException(ErrorCode.ASSISTANT_RUN_ALREADY_FINISHED, 'Прогон уже завершён');
    }
    // Всегда прерываем активный контроллер в памяти (исключает гонку `queued → cancelled → running`).
    const hadActiveRunner = this.runner.cancel(runId);
    const cancelledQueued = await this.repo.cancelQueuedRun(runId);
    const cancelledContinuationRunId =
      (await this.continuation?.cancelBySession(row.sessionId)) ?? null;

    if (!hadActiveRunner && !cancelledQueued) {
      const cancelledNonTerminal =
        typeof this.repo.cancelNonTerminalRun === 'function'
          ? await this.repo.cancelNonTerminalRun(runId)
          : (await this.repo.updateRun(runId, {
              status: 'cancelled',
              finishedAt: new Date(),
              errorCode: 'cancelled',
              errorMessage: 'Прогон остановлен сотрудником',
            }),
            true);
      if (!cancelledNonTerminal && cancelledContinuationRunId !== runId) {
        throw new DomainException(ErrorCode.ASSISTANT_RUN_ALREADY_FINISHED, 'Прогон уже завершён');
      }
    }
    if ((!hadActiveRunner || cancelledQueued) && cancelledContinuationRunId !== runId) {
      await this.bus.publish(runId, 'run.cancelled', { workMs: null });
      this.bus.close(runId);
    }
    if (!cancelledQueued) {
      await this.repo.cancelQueuedRuns(row.sessionId);
    }
    return toRunDto((await this.repo.findRun(user.id, runId)) ?? row);
  }
}

/** Лимит прогона в секундах — для README/настроек (без квот, ADR-0044 п. 8). */
export const ASSISTANT_RUN_LIMITS = {
  maxRunSeconds: ASSISTANT_LIMITS.maxRunSeconds,
  maxSteps: ASSISTANT_LIMITS.maxSteps,
} as const;
