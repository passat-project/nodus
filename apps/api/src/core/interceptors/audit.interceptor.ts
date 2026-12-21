import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { PinoLogger } from 'nestjs-pino';
import { tap, type Observable } from 'rxjs';
import type { AuthUser } from '@nodus/contracts';

import { AUDIT_KEY, AUDIT_SKIP_KEY, type AuditMetadata } from '../decorators/audit.decorator.js';
import { REQUEST_USER_KEY } from '../decorators/get-user.decorator.js';
import { AuditRepository } from '../audit/audit.repository.js';
import { maskTokenPath } from '../logging/mask-token-path.js';

/** Действия, где личность участника скрывается в анонимном опросе: голос,
 *  отзыв голоса и свой вариант. Закрытие, правка и выгрузка всегда пишут
 *  актора — это действия модерации, анонимность голосующих они не раскрывают. */
const ANONYMOUS_POLL_ACTIONS = new Set([
  'chat.poll_vote',
  'chat.poll_vote_withdraw',
  'chat.poll_option_add',
]);

/** Ответ-сообщение опроса с anonymous=true. */
function isAnonymousPollBody(body: unknown): boolean {
  if (body === null || typeof body !== 'object' || !('poll' in body)) return false;
  const poll = (body as { poll?: unknown }).poll;
  return (
    poll !== null &&
    typeof poll === 'object' &&
    (poll as { anonymous?: unknown }).anonymous === true
  );
}

/** Скрывать ли актора: только у чувствительных к анонимности действий и
 *  только если опрос действительно анонимный (#1121). */
function redactsPollActor(action: string, body: unknown): boolean {
  return ANONYMOUS_POLL_ACTIONS.has(action) && isAnonymousPollBody(body);
}

/**
 * Аудит действий (I7): после успешного ответа маршрута с `@Audit(...)`
 * пишет запись в `audit_logs` (актор, действие, ip/user-agent, статус).
 * Сбой записи аудита не роняет ответ пользователю — ошибка уходит в лог
 * (аудит восстанавливается по event log, I9).
 */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly audit: AuditRepository,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(AuditInterceptor.name);
  }

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const metadata = this.reflector.getAllAndOverride<AuditMetadata>(AUDIT_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!metadata) {
      return next.handle();
    }

    const http = context.switchToHttp();
    const request = http.getRequest<FastifyRequest>();

    return next.handle().pipe(
      tap({
        next: (body: unknown) => {
          // Семантический no-op (#1049): состояние не изменилось — повторное
          // действие не оставляет следа ни в событиях, ни в аудите.
          if ((request as FastifyRequest & { [AUDIT_SKIP_KEY]?: boolean })[AUDIT_SKIP_KEY]) return;
          const reply = http.getResponse<FastifyReply>();
          const user = (request as FastifyRequest & { [REQUEST_USER_KEY]?: AuthUser })[
            REQUEST_USER_KEY
          ];
          // id сущности: из тела ответа, иначе из параметра маршрута (#55:
          // DELETE/спам отвечает 204 без тела — журнал не должен терять связь).
          const bodyId =
            body && typeof body === 'object' && 'id' in body && typeof body.id === 'string'
              ? body.id
              : undefined;
          const params = (request as FastifyRequest & { params?: Record<string, unknown> }).params;
          // Записи времени адресуются параметром `entryId` — без фолбэка
          // журнал терял id сущности у pause/resume/delete (#1049).
          // Сообщения (#1121): в маршруте есть и id беседы, и messageId —
          // сущность журнала именно message, поэтому messageId приоритетнее.
          const paramId =
            metadata.entity === 'message' && typeof params?.messageId === 'string'
              ? params.messageId
              : typeof params?.id === 'string'
                ? params.id
                : typeof params?.entryId === 'string'
                  ? params.entryId
                  : undefined;
          const bodyEntryId =
            body !== null && typeof body === 'object' && 'entryId' in body
              ? (body as { entryId?: unknown }).entryId
              : undefined;
          const entityId =
            bodyId ?? (typeof bodyEntryId === 'string' ? bodyEntryId : undefined) ?? paramId;
          // Анонимный опрос: личность голосующего не пишем ни в actorId,
          // ни в ip/user-agent (нарушило бы анонимность, #1121). Только для
          // голоса/отзыва/своего варианта — закрытие и правка пишут актора.
          const anonymousPoll = redactsPollActor(metadata.action, body);
          this.audit
            .append({
              actorId: anonymousPoll ? null : (user?.id ?? null),
              action: metadata.action,
              entityType: metadata.entity,
              entityId,
              details: {
                method: request.method,
                // Токен приглашения/сброса и fragment — не в аудите (#101, O6).
                path: maskTokenPath(request.url.split(/[?#]/, 1)[0] ?? ''),
                statusCode: reply.statusCode,
                traceId: String(request.id),
              },
              ip: anonymousPoll ? undefined : request.ip,
              userAgent: anonymousPoll ? undefined : request.headers['user-agent'],
            })
            .catch((error: unknown) =>
              this.logger.error({ err: error, action: metadata.action }, 'Audit write failed'),
            );
        },
      }),
    );
  }
}
