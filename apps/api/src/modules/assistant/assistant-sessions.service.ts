import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import type { AuthUser } from '@nodus/contracts';
import {
  ASSISTANT_LIMITS,
  ErrorCode,
  ui,
  type AssistantContext,
  type AssistantMessageList,
  type AssistantSession,
  type AssistantSessionList,
  type CreateAssistantSessionBody,
  type SendAssistantMessageBody,
  type SendAssistantMessageResponse,
  type UpdateAssistantSessionBody,
} from '@nodus/contracts';

import { FeatureFlagService } from '../../core/feature-flags/feature-flag.service.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { AgentRunnerService } from './agent/agent-runner.service.js';
import { AssistantContinuationService } from './agent/continuation.service.js';
import { AssistantContextRepository } from './assistant-context.repository.js';
import { AssistantRepository } from './assistant.repository.js';
import { toCompactionDto, toMessageDto, toSessionDto } from './assistant.serializers.js';
import type { ScreenContext } from './tools/tool-definition.js';

/** Раздел портала в контексте: id из nav-registry (латиница, короткий). */
const MODULE_ID_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;

/**
 * Сессии и отправка сообщений (ADR-0043 п. 6): доступ только к своим
 * диалогам (чужая сессия — 404, существование не раскрываем).
 *
 * `POST` сообщения создаёт запись сотрудника и прогон, отвечает 202 —
 * генерация идёт асинхронно, поток отдаётся отдельным SSE-маршрутом.
 */
@Injectable()
export class AssistantSessionsService {
  constructor(
    private readonly repo: AssistantRepository,
    private readonly contextRepo: AssistantContextRepository,
    private readonly runner: AgentRunnerService,
    private readonly continuation: AssistantContinuationService,
    private readonly featureFlags: FeatureFlagService,
  ) {}

  async list(user: AuthUser): Promise<AssistantSessionList> {
    const rows = await this.repo.listSessions(user.id, ASSISTANT_LIMITS.maxSessions);
    return { items: rows.map(toSessionDto), nextCursor: null };
  }

  async create(user: AuthUser, body: CreateAssistantSessionBody): Promise<AssistantSession> {
    const title = body.title?.trim() ?? '';
    if (typeof this.repo.createSessionWithinLimit === 'function') {
      const row = await this.repo.createSessionWithinLimit(
        user.id,
        title,
        ASSISTANT_LIMITS.maxSessions,
      );
      if (!row) {
        throw new DomainException(
          ErrorCode.RATE_LIMITED,
          `Достигнут лимит активных диалогов ассистента (${ASSISTANT_LIMITS.maxSessions})`,
        );
      }
      return toSessionDto(row);
    }
    if (typeof this.repo.countActiveSessions === 'function') {
      const count = await this.repo.countActiveSessions(user.id);
      if (count >= ASSISTANT_LIMITS.maxSessions) {
        throw new DomainException(
          ErrorCode.RATE_LIMITED,
          `Достигнут лимит активных диалогов ассистента (${ASSISTANT_LIMITS.maxSessions})`,
        );
      }
    }
    const row = await this.repo.createSession(user.id, title);
    return toSessionDto(row);
  }

  async update(
    user: AuthUser,
    id: string,
    body: UpdateAssistantSessionBody,
  ): Promise<AssistantSession> {
    const row = await this.repo.updateSession(user.id, id, body);
    if (!row) throw DomainException.notFound('Диалог не найден');
    return toSessionDto(row);
  }

  /** Удаление диалога «крестиком» в списке (18.11): сначала останавливаем прогон и резерв, затем удаляем. */
  async remove(user: AuthUser, id: string): Promise<void> {
    const session = await this.repo.findSession(user.id, id);
    if (!session) throw DomainException.notFound('Диалог не найден');
    await this.continuation.cancelBySession?.(id);
    this.runner.cancelBySession?.(id);
    const deleted = await this.repo.deleteSession(user.id, id);
    if (!deleted) throw DomainException.notFound('Диалог не найден');
  }

  async messages(user: AuthUser, id: string): Promise<AssistantMessageList> {
    const session = await this.repo.findSession(user.id, id);
    if (!session) throw DomainException.notFound('Диалог не найден');
    const [rows, checkpoints] = await Promise.all([
      this.repo.listMessages(id, 200),
      this.contextRepo.listContextCheckpoints(id),
    ]);
    return {
      items: rows.map(toMessageDto),
      nextCursor: null,
      compactions: checkpoints.map(toCompactionDto),
    };
  }

  /**
   * Отправить сообщение: создаём вопрос сотрудника и прогон, запускаем цикл
   * без ожидания и отвечаем `202 { runId, messageId }`.
   */
  async sendMessage(
    user: AuthUser,
    id: string,
    body: SendAssistantMessageBody,
    authorization: string,
  ): Promise<SendAssistantMessageResponse> {
    // Общий гейт стартов сессии: «свободна?» и запуск прогона атомарны
    // относительно продолжений пачки (валидация 18.11.2026).
    return this.continuation.runExclusive(id, () =>
      this.sendMessageOnce(user, id, body, authorization),
    );
  }

  private async sendMessageOnce(
    user: AuthUser,
    id: string,
    body: SendAssistantMessageBody,
    authorization: string,
  ): Promise<SendAssistantMessageResponse> {
    const session = await this.repo.findSession(user.id, id);
    if (!session) throw DomainException.notFound('Диалог не найден');
    if (session.archivedAt) {
      throw new DomainException(ErrorCode.CONFLICT, 'Диалог в архиве: отправка недоступна');
    }
    // Один прогон на сессию (ADR-0043 п. 6): пока агент печатает или ждёт
    // отложенное продолжение пачки, второй прогон писал бы параллельно.
    // Текст возвращается в композер (ошибка мутации), «Продолжить сейчас»
    // остаётся путём повтора.
    if (this.runner.isSessionActive(id) || this.continuation.hasPendingResume(id)) {
      throw new DomainException(
        ErrorCode.CONFLICT,
        this.runner.isCompacting?.(id)
          ? ui.assistant.compactingConflict
          : 'Ответ ещё печатается — дождитесь завершения',
      );
    }
    if (this.runner.isUserOverRunLimit?.(user.id)) {
      throw new DomainException(
        ErrorCode.RATE_LIMITED,
        'Слишком много одновременных запросов к ассистенту — дождитесь завершения текущих',
      );
    }

    const text = body.text.trim();
    const screen = normalizeScreenContext(body.context);
    // Байпас (ADR-0048) — снимок на прогон: следующий вопрос без него снова
    // спрашивает подтверждение. В БД — для аудита и восстановления картины.
    const autoExecute = body.bypass === true;
    // Новое сообщение = «Продолжить сейчас» (#916, п. 4): открытые пачки
    // закрываются для автопродолжения, карточки остаются рабочими, их
    // состояния уйдут в историю следующего прогона.
    await this.repo.closeOpenBatches(id, user.id);
    const runId = randomUUID();
    await this.repo.createRun({
      id: runId,
      sessionId: id,
      userId: user.id,
      providerId: null,
      modelId: null,
      autoExecute,
    });
    const message = await this.repo.createMessage({
      sessionId: id,
      runId,
      role: 'user',
      text,
    });
    // Заголовок сессии — первый вопрос (как в чатах): пустая сессия получает его.
    await this.repo.touchSession(
      id,
      message.createdAt,
      session.title.trim() ? undefined : titleFrom(text),
    );

    const features = await this.featureFlags.enabledModules();
    this.runner.start({
      runId,
      sessionId: id,
      userId: user.id,
      authorization,
      permissions: user.permissions,
      features,
      screen,
      autoExecute,
    });
    return { runId, messageId: message.id };
  }
}

/** Заголовок сессии из первого вопроса: одна строка, до 80 знаков. */
function titleFrom(text: string): string {
  const single = text.replace(/\s+/g, ' ').trim();
  return single.length > 80 ? `${single.slice(0, 77)}…` : single;
}

/**
 * Контекст экрана от клиента: не доверяем форме — мусор в разделе
 * отбрасывается, id карточки принимается только вместе с видом.
 */
export function normalizeScreenContext(context?: AssistantContext): ScreenContext {
  const moduleId =
    context?.moduleId && MODULE_ID_PATTERN.test(context.moduleId) ? context.moduleId : null;
  const cardKind = context?.cardKind ?? null;
  const cardId = cardKind && context?.cardId ? context.cardId : null;
  return { moduleId, cardKind: cardId ? cardKind : null, cardId };
}
