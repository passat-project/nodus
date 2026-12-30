import {
  DIRECTORY_EVENTS,
  ErrorCode,
  Permission,
  type AuthUser,
  type ChangeUserEmailDto,
  type ChangeUserEmailResponse,
  type MailDeliveryStatus,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import type { TransactionRunner } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import type { EventBus } from '../../core/events/event-bus.js';
import {
  assertSupervisionEmailManageable,
  isSupervisionEmailEnv,
} from '../../core/http/admin-supervision-emails.js';
import { RequestSecurityContext } from '../../core/http/request-security-context.js';
import { renderEmailChangedMail } from '../../core/mail/system-mail-templates.js';
import type { SystemMailer } from '../../core/ports/system-mailer.port.js';
import type { InvitationsRepository } from './invitations.repository.js';
import type { RoleAssignmentGuard } from './role-assignment-guard.service.js';
import { toUserCard } from './user-dto.js';
import type { UsersRepository } from './users.repository.js';

/** Зависимости операции смены рабочей почты (логина) сотрудника (#2043). */
export interface ChangeUserEmailDeps {
  users: UsersRepository;
  tx: TransactionRunner;
  eventBus: EventBus;
  guard: RoleAssignmentGuard;
  avatarUrlOf: (fileId: string | null) => string | null;
  invitations?: InvitationsRepository;
  systemMailer?: SystemMailer;
}

/**
 * Пост-коммит отправка уведомления активному сотруднику о смене рабочей почты (логина) (#2043).
 * Выполняется строго вне транзакции БД; сбой SMTP возвращает типизированный статус без 500.
 */
async function sendEmailChangedNotification(
  systemMailer: SystemMailer | undefined,
  params: {
    displayName: string;
    oldEmail: string;
    newEmail: string;
    changedAt: Date;
  },
): Promise<MailDeliveryStatus> {
  if (!systemMailer || !systemMailer.isAvailable()) {
    return { status: 'not_configured' };
  }
  const baseUrl = systemMailer.publicUrl();
  const loginUrl = baseUrl ? `${baseUrl}/login` : null;
  const rendered = renderEmailChangedMail({
    recipientName: params.displayName,
    oldEmail: params.oldEmail,
    newEmail: params.newEmail,
    changedAt: params.changedAt,
    loginUrl,
  });
  return systemMailer.send({
    kind: 'email_changed',
    to: params.newEmail,
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
  });
}

/**
 * Смена рабочей почты (логина) сотрудника администратором в «Режиме администратора» (#2043):
 * - требует живого `Permission.CORE_ADMIN` в БД внутри транзакции под замком роли `admin`;
 * - защищает учётки и адреса из `ADMIN_SUPERVISION_EMAILS` в обе стороны (`oldEmail` и `newEmail`);
 * - единый порядок замков `adminRole → user → user_tokens` исключает дедлоки;
 * - для `active` другого сотрудника отзывает reset-токены, эмитит `USER_EMAIL_CHANGED`
 *   (`revokeSessions: true`) для немедленного завершения всех сессий/WS/офиса/ассистента/push;
 * - для самого себя (`isSelf`) передаёт `keepSessionId` текущей сессии: чужие устройства
 *   разлогиниваются, а текущая сессия остаётся активной (как при смене своего пароля),
 *   чтобы админ увидел статус доставки письма и мог сразу исправить опечатку;
 * - для `invited` отзывает активные invite-токены; для `deactivated` обновляет адрес без письма.
 */
export async function changeUserEmailOf(
  id: string,
  dto: ChangeUserEmailDto,
  actor: AuthUser,
  deps: ChangeUserEmailDeps,
): Promise<ChangeUserEmailResponse> {
  // Канонический нижний регистр UUID и нормализованный email (CHECK users_email_normalized).
  const targetId = id.toLowerCase();
  const newEmail = dto.email.trim().toLowerCase();
  const isSelf = targetId === actor.id.toLowerCase();
  const currentSessionId = isSelf
    ? (RequestSecurityContext.current()?.sessionId?.toLowerCase() ?? undefined)
    : undefined;

  // Быстрая защита от присвоения адреса серверного надзора обычным администратором (#2018, #2043).
  assertSupervisionEmailManageable(newEmail);

  let committed: {
    user: ReturnType<typeof toUserCard>;
    oldEmail: string;
    newEmail: string;
    displayName: string;
    status: 'active' | 'deactivated' | 'invited';
    revokeSessions: boolean;
    keepSessionId?: string;
  };

  try {
    committed = await deps.tx.run(async (tx) => {
      // Монотонный порядок замков `adminRole → user → user_tokens` закрывает TOCTOU и дедлоки.
      await deps.guard.lockAdminRole(tx);
      await deps.users.lockForUpdate(targetId, tx);

      const livePermissions = await deps.guard.liveActorPermissions(actor, tx);
      if (!livePermissions.includes(Permission.CORE_ADMIN)) {
        throw DomainException.forbidden(
          'Active administrator mode is required to change user email',
        );
      }

      const current = await deps.users.findCardById(targetId, tx);
      if (!current) {
        throw DomainException.notFound('User not found');
      }

      // Проверяем оба адреса: нельзя ни трогать супервайзера, ни назначить его адрес другому (#2018).
      assertSupervisionEmailManageable(current.email);
      assertSupervisionEmailManageable(newEmail);
      // Дополнительно сверяем живой email актора в БД при работе с адресами серверного надзора:
      // закрывает окно использования устаревшего JWT с `admSup: true` после смены адреса актора.
      const actorId = actor.id.toLowerCase();
      if (isSupervisionEmailEnv(current.email) || isSupervisionEmailEnv(newEmail)) {
        const actorRow = isSelf ? current : await deps.users.findCardById(actorId, tx);
        if (!actorRow || !isSupervisionEmailEnv(actorRow.email)) {
          throw DomainException.forbidden(
            'Active server supervision email is required to manage supervision accounts',
          );
        }
      }

      if (current.email.toLowerCase() === newEmail) {
        throw new DomainException(
          ErrorCode.DIRECTORY_EMAIL_UNCHANGED,
          'New email matches current email',
        );
      }
      if (await deps.users.emailExists(newEmail, tx)) {
        throw new DomainException(ErrorCode.DIRECTORY_EMAIL_TAKEN, 'Email already registered');
      }

      const updated = await deps.users.update(targetId, { email: newEmail }, tx);
      // Старые одноразовые ссылки привязаны к прежнему email — аннулируем в той же транзакции.
      if (current.status === 'invited') {
        await deps.invitations?.revokeActive(targetId, 'invite', tx);
      } else {
        await deps.invitations?.revokeActive(targetId, 'reset', tx);
      }

      const revokeSessions = current.status === 'active';
      // При выводе собственной учётки из `ADMIN_SUPERVISION_EMAILS` текущую сессию не сохраняем:
      // все сессии и `admin-exp:<sid>` отзываются немедленно (без окна `admSup: true`).
      const losesSupervision =
        isSelf && isSupervisionEmailEnv(current.email) && !isSupervisionEmailEnv(newEmail);
      const keepSessionId =
        revokeSessions && currentSessionId && !losesSupervision ? currentSessionId : undefined;
      await deps.eventBus.emit(
        tx,
        DIRECTORY_EVENTS.USER_UPDATED,
        { userId: targetId, changedFields: ['email'] },
        { actorId: actor.id, aggregateType: 'user', aggregateId: targetId },
      );
      await deps.eventBus.emit(
        tx,
        DIRECTORY_EVENTS.USER_EMAIL_CHANGED,
        {
          userId: targetId,
          oldEmail: current.email,
          newEmail,
          status: current.status,
          revokeSessions,
          ...(keepSessionId ? { keepSessionId } : {}),
        },
        { actorId: actor.id, aggregateType: 'user', aggregateId: targetId },
      );

      return {
        user: toUserCard(updated, deps.avatarUrlOf),
        oldEmail: current.email,
        newEmail,
        displayName: updated.displayName,
        status: current.status,
        revokeSessions,
        keepSessionId,
      };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new DomainException(ErrorCode.DIRECTORY_EMAIL_TAKEN, 'Email already registered');
    }
    throw error;
  }

  // Письмо-уведомление уходит только активному сотруднику и строго после коммита транзакции.
  const mailDelivery =
    committed.status === 'active'
      ? await sendEmailChangedNotification(deps.systemMailer, {
          displayName: committed.displayName,
          oldEmail: committed.oldEmail,
          newEmail: committed.newEmail,
          changedAt: new Date(),
        })
      : undefined;

  return {
    id: targetId,
    user: committed.user,
    oldEmail: committed.oldEmail,
    newEmail: committed.newEmail,
    revokedSessions: committed.revokeSessions,
    ...(committed.keepSessionId ? { keptCurrentSession: true } : {}),
    ...(mailDelivery ? { mailDelivery } : {}),
  };
}
