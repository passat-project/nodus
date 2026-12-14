import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { ErrorCode } from '@nodus/contracts';
import type { PinoLogger } from 'nestjs-pino';

import type { AuditRepository } from '../../../core/audit/audit.repository.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { FileAccessRegistry } from '../../../core/ports/file-access.registry.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { OfficeSessionsStore } from './office-sessions.store.js';
import { parseHttpUrl } from './office-url.js';

/** Потолок скачивания собранной копии из кэша DS (#182): с избытком покрывает
 *  офисные документы (лимит загрузки вложений — 100 МБ), защищает память api. */
const SAVE_DOWNLOAD_CAP_BYTES = 128 * 1024 * 1024;

/** Тело колбэка документ-сервера (протокол DS, не наш контракт):
 *  api.onlyoffice.com/docs/docs-api/usage-api/callback-handler/. */
export interface OfficeCallbackBody {
  status: number;
  key: string;
  url?: string;
  filetype?: string;
  users?: string[];
  actions?: { type: number; userid: string }[];
  lastsave?: string;
  forcesavetype?: number;
  notmodified?: boolean;
  /** JWT в теле (при JWT_IN_BODY у DS); обычно токен приходит в заголовке. */
  token?: string;
}

/** Итог проверки состава редакторов документа для колбэка сохранения. */
export type OfficeEditorCheck =
  | { kind: 'unavailable'; error: unknown }
  | { kind: 'ok'; editors: string[]; allDeactivated: boolean };

/**
 * Вторая линия после drop (#356, SEC-03): проверяет, активны ли авторы правок.
 * Сначала проверяются конкретные `callbackUsers` (`body.users` из колбэка DS):
 * если все авторы текущего сохранения деактивированы — сохранение отклоняется,
 * даже если в 7-дневном реестре сессий числится другой активный редактор.
 * При отсутствии `callbackUsers` используется реестр сессий (`editorsOf`).
 */
export async function registeredEditorsCheck(
  sessions: OfficeSessionsStore,
  profiles: UserProfileReader,
  documentKey: string,
  callbackUsers?: readonly string[],
): Promise<OfficeEditorCheck> {
  const explicit = (callbackUsers ?? []).filter((id): id is string => Boolean(id));
  if (explicit.length > 0) {
    const activeExplicit = await profiles.filterActiveUserIds(explicit);
    if (activeExplicit.length === 0) {
      return { kind: 'ok', editors: explicit, allDeactivated: true };
    }
  }
  let editors: string[];
  try {
    editors = await sessions.editorsOf(documentKey);
  } catch (error) {
    return { kind: 'unavailable', error };
  }
  if (editors.length === 0) return { kind: 'ok', editors, allDeactivated: false };
  const active = await profiles.filterActiveUserIds(editors);
  return { kind: 'ok', editors, allDeactivated: active.length === 0 };
}

/**
 * Проверяет через доменные контрибьюторы прав файлов (`FileAccessRegistry`),
 * заморожен ли файл (`immutable`) или лишён ли доступа (`deny`) любой из
 * участников текущего сохранения (SEC-03, #464).
 */
export async function isFileImmutable(
  fileAccess: FileAccessRegistry | undefined,
  fileId: string,
  actorIds: string | readonly string[],
): Promise<boolean> {
  const ids = typeof actorIds === 'string' ? [actorIds] : actorIds;
  const contributors = fileAccess?.contributors() ?? [];
  if (contributors.length === 0 || ids.length === 0) return false;
  for (const actorId of ids) {
    for (const contributor of contributors) {
      const decision = await contributor.check(fileId, actorId);
      if (decision?.immutable || decision?.deny) return true;
    }
  }
  return false;
}

/** Записывает в журнал аудита отказ сохранения версии ONLYOFFICE. */
export async function recordOfficeSaveRejected(
  audit: AuditRepository,
  fileId: string,
  details: Record<string, unknown>,
): Promise<void> {
  await audit.append({
    actorId: null,
    action: 'files.office_save_rejected',
    entityType: 'file',
    entityId: fileId,
    details,
  });
}

/**
 * Fail-closed (SSRF): скачиваем ТОЛЬКО с внутреннего origin DS — от body.url
 * берутся лишь путь и query. Невалидный url колбэка или кривой
 * OFFICE_INTERNAL_URL — отказ, а не fetch сырого url.
 */
export function toInternalOfficeUrl(internalUrl: string, url: string): string {
  const base = parseHttpUrl(internalUrl);
  if (!base) {
    throw new Error('OFFICE_INTERNAL_URL is not a valid http(s) URL');
  }
  const parsed = parseHttpUrl(url);
  if (!parsed) {
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'Document server callback url is not a valid http(s) URL',
    );
  }
  return `${base.origin}${parsed.pathname}${parsed.search}`;
}

/**
 * Скачивание собранного файла из кэша DS с подменой origin на внутренний адрес,
 * проверкой потолка размера (#182) и вычислением SHA-256 для CAS (#1504).
 * Запись в SILO выполняется отдельно через `ContentBlobService.stageBufferForCommit`.
 */
export async function downloadOfficeSave(opts: {
  internalUrl: string;
  url: string;
  fileName: string;
  logger: PinoLogger;
}): Promise<{ body: Buffer; bytes: number; sha256: string }> {
  const internal = toInternalOfficeUrl(opts.internalUrl, opts.url);
  const response = await fetch(internal, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok || !response.body) {
    throw new Error(`Office save download failed (${response.status}) for ${opts.fileName}`);
  }
  const declared = Number(response.headers.get('content-length') ?? -1);
  const expectedMd5 = new URL(internal).searchParams.get('md5');
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of Readable.fromWeb(
    response.body as Parameters<typeof Readable.fromWeb>[0],
  )) {
    total += (chunk as Buffer).length;
    if (total > SAVE_DOWNLOAD_CAP_BYTES) {
      throw new Error(`Office save exceeds download cap for ${opts.fileName}`);
    }
    chunks.push(chunk as Buffer);
  }
  const body = Buffer.concat(chunks, total);
  const bytes = body.length;
  const sha256 = createHash('sha256').update(body).digest('hex');
  if (declared >= 0 && bytes !== declared) {
    opts.logger.warn(
      { fileName: opts.fileName, declared, bytes },
      'Office save size differs from content-length; stored by actual bytes',
    );
  }
  if (expectedMd5 && createHash('md5').update(body).digest('base64url') !== expectedMd5) {
    opts.logger.warn(
      { fileName: opts.fileName, expectedMd5 },
      'Office save DS cache signature differs from body md5 (informational)',
    );
  }
  return { body, bytes, sha256 };
}

/** lastsave колбэка → мс (bigint для file_versions.source_lastsave). */
export function toLastsaveMs(iso: string | undefined): bigint | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? BigInt(ms) : null;
}

/**
 * Причина дедупликации колбэка под замком строки файла (`FOR UPDATE`, AUD-015, #1451):
 * - `'same_lastsave'` — повторная доставка того же сохранения (тот же ключ + тот же lastsave);
 * - `'concurrent_no_lastsave'` — параллельный ретрай без lastsave: между чтением снимка
 *   (`expectedVersion`) и замком под тем же ключом уже записана версия (`file.version + 1 !== expectedVersion`);
 * - `null` — сохранение новое и должно быть записано.
 */
export function officeCallbackDuplicateReason(input: {
  callbackKey: string;
  incomingLastsave: bigint | null;
  currentVersion: number;
  expectedVersion: number;
  latest: { sourceKey: string | null; sourceLastsave: bigint | null } | null;
}): 'same_lastsave' | 'concurrent_no_lastsave' | null {
  if (input.latest?.sourceKey !== input.callbackKey) return null;
  if (input.incomingLastsave !== null) {
    return input.latest.sourceLastsave === input.incomingLastsave ? 'same_lastsave' : null;
  }
  return input.currentVersion + 1 !== input.expectedVersion ? 'concurrent_no_lastsave' : null;
}
