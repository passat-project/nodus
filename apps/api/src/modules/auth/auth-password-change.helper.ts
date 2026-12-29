import { DIRECTORY_EVENTS, ErrorCode } from '@nodus/contracts';

import type { PasswordService } from '../../core/crypto/password.service.js';
import type { TransactionRunner } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import type { EventBus } from '../../core/events/event-bus.js';
import type { AuthRepository, SessionRow } from './auth.repository.js';
import {
  bestEffortRevokeUser,
  issueSessionTokens,
  sessionInvalidError,
  toAuthUser,
  type IssuedSession,
} from './auth-session.helper.js';
import type { IdentityLoader } from './identity.loader.js';
import type { RevokedUsersStore } from './revoked-users.store.js';
import type { SignAccessTokenOptions, TokenService } from './token.service.js';

/**
 * Смена пароля и grace-проверка refresh (вынесено из `AuthService` по I5, #2018):
 * атомарное обновление пароля, сброс `admin_elevated_until` текущей сессии, отзыв
 * чужих сессий и публикация outbox `USER_SESSIONS_REVOKED`.
 */

/** В grace-ветке refresh перепроверяет `adminElevatedUntil` перед выдачей `adm`-токена (#2018). */
export async function issueGraceRefreshTokens(params: {
  session: SessionRow;
  cachedRefresh: string;
  identity: Parameters<typeof toAuthUser>[0];
  tokenOpts?: SignAccessTokenOptions;
  authRepository: Pick<AuthRepository, 'findSessionById'>;
  identityLoader: IdentityLoader;
  tokenService: TokenService;
}): Promise<IssuedSession> {
  if (params.tokenOpts?.adminModeUntil) {
    const latest = await params.authRepository.findSessionById(params.session.id);
    if (!latest?.adminElevatedUntil || latest.adminElevatedUntil <= new Date()) {
      const plain = await params.identityLoader.load(params.session.userId, undefined, {
        adminMode: false,
        supervision: false,
      });
      if (!plain || plain.status !== 'active') throw sessionInvalidError(true);
      return issueSessionTokens(
        params.tokenService,
        params.session.id,
        params.cachedRefresh,
        plain,
      );
    }
  }
  return issueSessionTokens(
    params.tokenService,
    params.session.id,
    params.cachedRefresh,
    params.identity,
    params.tokenOpts,
  );
}

/** Выполняет смену пароля, атомарный сброс `admin_elevated_until` и отзыв остальных сессий (#2018). */
export async function changeUserPassword(params: {
  userId: string;
  oldPassword: string;
  newPassword: string;
  currentSessionId: string | null;
  authRepository: AuthRepository;
  passwordService: PasswordService;
  txRunner?: TransactionRunner;
  eventBus?: EventBus;
  revokedUsers?: RevokedUsersStore;
}): Promise<void> {
  const { userId, oldPassword, newPassword, currentSessionId, authRepository } = params;
  const profile = await authRepository.findProfileById(userId);
  const credentials = profile ? await authRepository.findCredentialsByEmail(profile.email) : null;
  if (
    !credentials ||
    credentials.passwordHash === null ||
    !(await params.passwordService.verify(credentials.passwordHash, oldPassword))
  ) {
    throw new DomainException(ErrorCode.AUTH_INVALID_CREDENTIALS, 'Invalid password');
  }
  const hash = await params.passwordService.hash(newPassword);
  const saveAndRevoke = async (tx?: Parameters<AuthRepository['updatePassword']>[2]) => {
    if (tx) await authRepository.updatePassword(userId, hash, tx);
    else await authRepository.updatePassword(userId, hash);
    let clearedAdminExpSec: number | null = null;
    if (currentSessionId) {
      if (typeof authRepository.clearSessionAdminElevatedUntilForUser === 'function') {
        const prev = await authRepository.clearSessionAdminElevatedUntilForUser(
          currentSessionId,
          userId,
          tx,
        );
        if (prev) clearedAdminExpSec = Math.floor(prev.getTime() / 1000);
      } else if (typeof authRepository.setSessionAdminElevatedUntil === 'function') {
        await authRepository.setSessionAdminElevatedUntil(currentSessionId, null, tx);
      }
    }
    const ids =
      (await (tx
        ? authRepository.revokeAllSessions(userId, currentSessionId ?? undefined, tx)
        : authRepository.revokeAllSessions(userId, currentSessionId ?? undefined))) ?? [];
    if (tx && params.eventBus) {
      await params.eventBus.emit(
        tx,
        DIRECTORY_EVENTS.USER_SESSIONS_REVOKED,
        {
          userId,
          allowReauth: Boolean(currentSessionId),
          revokedSessionIds: ids,
          ...(currentSessionId && clearedAdminExpSec !== null
            ? { clearAdminModeSessionId: currentSessionId, clearedAdminExpSec }
            : {}),
        },
        { actorId: userId, aggregateType: 'user', aggregateId: userId },
      );
    }
    return { ids, clearedAdminExpSec };
  };
  const { ids: revokedIds, clearedAdminExpSec } = params.txRunner
    ? await params.txRunner.run((tx) => saveAndRevoke(tx))
    : await saveAndRevoke();
  if (currentSessionId && clearedAdminExpSec !== null && params.revokedUsers) {
    if (typeof params.revokedUsers.setAdminModeOffIfBefore === 'function') {
      await params.revokedUsers
        .setAdminModeOffIfBefore(currentSessionId, clearedAdminExpSec)
        .catch(() => undefined);
    } else if (typeof params.revokedUsers.setAdminModeOff === 'function') {
      await params.revokedUsers.setAdminModeOff(currentSessionId).catch(() => undefined);
    }
  }
  await bestEffortRevokeUser(params.revokedUsers, userId, revokedIds, {
    marginSeconds: currentSessionId ? -1 : 5,
  });
}
