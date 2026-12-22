import { isIP } from 'node:net';

import { ErrorCode } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { isLinkLocalOrZeroIpAddress, isPrivateIpAddress } from '../../../core/http/ip-ranges.js';

/** Внутренние суффиксы доменов локальной/корпоративной сети. */
const LOCAL_HOST_SUFFIXES = ['.localhost', '.local', '.internal'];

/** Имена loopback-хостов. */
const LOOPBACK_HOSTS = new Set([
  'localhost',
  'ip6-localhost',
  'ip6-loopback',
  'localhost.localdomain',
]);

/**
 * Служебные контейнеры и внутренние сервисы стека Nodus: обращение к ним
 * из настроек LLM-провайдера запрещено всегда, даже при наличии allowlist.
 */
const FORBIDDEN_INTERNAL_HOSTS = new Set([
  'postgres',
  'nodus_postgres',
  'nodus-postgres',
  'redis',
  'nodus_redis',
  'nodus-redis',
  'minio',
  'nodus_minio',
  'nodus-minio',
  'silo',
  'nodus_silo',
  'api',
  'nodus_api',
  'nodus-api',
  'gateway',
  'nodus_gateway',
  'nodus-gateway',
  'web',
  'nodus_web',
  'nodus-web',
  'caddy',
  'nodus_caddy',
  'nodus-caddy',
  'gotenberg',
  'nodus_gotenberg',
  'nodus-gotenberg',
  'nodus_gotenberg_sandbox',
  'documentserver',
  'nodus_documentserver',
  'nodus-documentserver',
  'onlyoffice',
  'stt',
  'nodus_stt',
  'nodus-stt',
  'ocr',
  'nodus_ocr',
  'nodus-ocr',
  'embed',
  'nodus_embed',
  'nodus-embed',
  'rerank',
  'nodus_rerank',
  'nodus-rerank',
  'clamav',
  'nodus_clamav',
  'nodus-clamav',
]);

/** Разбирает переменную окружения `ASSISTANT_LOCAL_LLM_ALLOWLIST` в нормализованный список записей. */
export function parseLocalLlmAllowlist(
  raw: string | undefined = process.env.ASSISTANT_LOCAL_LLM_ALLOWLIST,
): readonly string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

/** Проверяет, входит ли конкретный `(host, port)` в allowlist локальных LLM-серверов. */
function isHostInAllowlist(host: string, port: string, allowlist: readonly string[]): boolean {
  const hostPort = port ? `${host}:${port}` : host;
  const bracketedHostPort = host.includes(':') && port ? `[${host}]:${port}` : hostPort;
  for (const rawEntry of allowlist) {
    const entry = rawEntry.trim().toLowerCase();
    if (!entry) continue;
    if (entry === host || entry === hostPort || entry === bracketedHostPort) {
      return true;
    }
    if (host.includes(':') && entry === `[${host}]`) {
      return true;
    }
  }
  return false;
}

/** Определяет, указывает ли нормализованный хост во внутреннюю/локальную сеть. */
function isLocalOrPrivateHost(host: string): boolean {
  if (LOOPBACK_HOSTS.has(host)) return true;
  if (LOCAL_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  if (!host.includes('.')) return true;
  if (isIP(host) !== 0 && isPrivateIpAddress(host)) return true;
  return false;
}

/**
 * Проверяет базовый URL LLM-провайдера и классифицирует контур (`isLocal` vs облачный).
 * Всегда блокирует query/hash, link-local/metadata адреса и внутренние контейнеры Nodus.
 * Локальные адреса (Ollama/vLLM) допускаются только при явном указании в `ASSISTANT_LOCAL_LLM_ALLOWLIST`.
 */
export function assertAllowedProviderUrl(
  rawUrl: string,
  allowlist: readonly string[] = parseLocalLlmAllowlist(),
): { isLocal: boolean } {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.includes('?') || trimmed.includes('#')) {
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'Адрес провайдера не должен содержать параметры запроса или фрагмент',
      { field: 'baseUrl' },
    );
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Адрес провайдера некорректен', {
      field: 'baseUrl',
    });
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) {
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'Допустимы только адреса http(s) без логина и пароля',
      { field: 'baseUrl' },
    );
  }
  const host = url.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  if (!host) {
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Адрес провайдера некорректен', {
      field: 'baseUrl',
    });
  }
  if (FORBIDDEN_INTERNAL_HOSTS.has(host)) {
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'Адрес указывает на внутренний сервис портала и запрещён',
      { field: 'baseUrl' },
    );
  }
  if (isIP(host) !== 0 && isLinkLocalOrZeroIpAddress(host)) {
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'Адрес указывает на запрещённый служебный диапазон',
      { field: 'baseUrl' },
    );
  }

  const effectivePort = url.port || (url.protocol === 'https:' ? '443' : '80');
  if (isLocalOrPrivateHost(host)) {
    if (!isHostInAllowlist(host, effectivePort, allowlist)) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Локальный адрес провайдера должен быть явно разрешён в ASSISTANT_LOCAL_LLM_ALLOWLIST',
        { field: 'baseUrl' },
      );
    }
    return { isLocal: true };
  }

  return { isLocal: false };
}

/**
 * Классифицирует провайдер как локальный (`true`) или облачный (`false`, fail-closed).
 * Используется для политики приватности контекста (ADR-0044/0050).
 */
export function isLocalProviderUrl(
  rawUrl: string,
  allowlist: readonly string[] = parseLocalLlmAllowlist(),
): boolean {
  try {
    return assertAllowedProviderUrl(rawUrl, allowlist).isLocal;
  } catch {
    return false;
  }
}
