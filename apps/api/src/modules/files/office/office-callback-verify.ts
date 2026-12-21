import { ErrorCode } from '@nodus/contracts';
import type { PinoLogger } from 'nestjs-pino';

import type { AuditRepository } from '../../../core/audit/audit.repository.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { OfficeConfig } from './office.config.js';
import type { OfficeSessionsStore } from './office-sessions.store.js';
import {
  officeCallbackBodySchema,
  recordOfficeSaveRejected,
  registeredEditorsCheck,
  type OfficeCallbackBody,
} from './office-save-guard.js';
import type { OfficeTokenService } from './office-token.service.js';

/**
 * Верифицирует `Authorization: Bearer <HS256-JWT>` колбэка ONLYOFFICE (#1709):
 * возвращает валидированный payload строго из подписанного `decoded.payload`
 * и проверяет привязку `payload.key` к `fileId` маршрута.
 */
export async function verifyOfficeCallbackSender(
  config: OfficeConfig,
  tokens: OfficeTokenService,
  fileId: string,
  authorization: string | undefined,
): Promise<OfficeCallbackBody> {
  if (!config.enabled) {
    throw DomainException.unauthenticated('Document server is disabled');
  }
  const match = authorization?.match(/^Bearer\s+(\S+)$/i);
  if (!match?.[1]) {
    throw DomainException.unauthenticated('Document server token is missing');
  }
  const decoded = await tokens.verify(match[1]);
  if (!decoded || typeof decoded.payload !== 'object' || decoded.payload === null) {
    throw DomainException.unauthenticated('Document server token is invalid');
  }
  const parsed = officeCallbackBodySchema.safeParse(decoded.payload);
  if (!parsed.success || !parsed.data.key.startsWith(`${fileId}.v`)) {
    throw DomainException.unauthenticated('Document server token payload is invalid');
  }
  return parsed.data;
}

/**
 * Вторая линия защиты сохранения ONLYOFFICE (#356, #1709):
 * проверяет активность редакторов и при недоступности Redis бросает `503` (fail-closed),
 * либо записывает аудит отказа и возвращает `null`, если сохранять версию нельзя.
 */
export async function resolveOfficeSaveEditors(deps: {
  sessions: OfficeSessionsStore;
  userProfiles: UserProfileReader;
  audit: AuditRepository;
  logger: PinoLogger;
  fileId: string;
  body: OfficeCallbackBody;
  onUnavailable: () => void;
}): Promise<string[] | null> {
  const { sessions, userProfiles, audit, logger, fileId, body, onUnavailable } = deps;
  const check = await registeredEditorsCheck(sessions, userProfiles, body.key, body.users);
  if (check.kind === 'unavailable') {
    onUnavailable();
    logger.warn(
      { fileId, key: body.key, err: check.error },
      'Office save deferred (503): session registry unavailable',
    );
    throw new DomainException(
      ErrorCode.INTERNAL_ERROR,
      'Office session registry is temporarily unavailable',
      undefined,
      503,
    );
  }
  if (check.allDeactivated) {
    logger.warn(
      { fileId, key: body.key, users: check.editors },
      'Office save rejected: all registered editors are deactivated',
    );
    await recordOfficeSaveRejected(audit, fileId, {
      key: body.key,
      reason: 'editors_deactivated',
      editors: check.editors,
    });
    return null;
  }
  if (check.activeEditors.length === 0) {
    logger.warn({ fileId, key: body.key }, 'Office save rejected: no registered editors found');
    await recordOfficeSaveRejected(audit, fileId, {
      key: body.key,
      reason: 'no_registered_editors',
    });
    return null;
  }
  return check.activeEditors;
}

/** Проверяет, соответствует ли ключ колбэка текущей версии, активной edit-сессии или последней сохранённой версии. */
export function isValidOfficeCallbackKey(
  fileId: string,
  version: number,
  callbackKey: string,
  activeEditKey: string | null,
  latestSourceKey: string | null | undefined,
): boolean {
  return (
    callbackKey === `${fileId}.v${version}` ||
    (activeEditKey !== null && callbackKey === activeEditKey) ||
    latestSourceKey === callbackKey
  );
}

/** Быстрая проверка дубля/устаревшего ключа до скачивания файла из ONLYOFFICE. */
export async function findPreSaveSkipReason(deps: {
  fileId: string;
  fileVersion: number;
  callbackKey: string;
  incomingLastsave: bigint | null;
  activeEditKey: string | null;
  latest?: { sourceKey: string | null; sourceLastsave: bigint | null };
  findNextVersion: (nextVersion: number) => Promise<{
    sourceKey: string | null;
    sourceLastsave: bigint | null;
  } | null>;
}): Promise<string | null> {
  const { fileId, fileVersion, callbackKey, incomingLastsave, activeEditKey, latest } = deps;
  if (
    !isValidOfficeCallbackKey(fileId, fileVersion, callbackKey, activeEditKey, latest?.sourceKey)
  ) {
    return 'outdated_key';
  }
  if (
    latest?.sourceKey === callbackKey &&
    incomingLastsave !== null &&
    latest.sourceLastsave === incomingLastsave
  ) {
    return 'same_lastsave';
  }
  const existing = await deps.findNextVersion(fileVersion + 1);
  if (
    existing?.sourceKey === callbackKey &&
    (incomingLastsave === null || existing.sourceLastsave === incomingLastsave)
  ) {
    return 'unique_key_dedup';
  }
  return null;
}
