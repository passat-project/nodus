import { isIP } from 'node:net';

import { isPrivateIpAddress } from '../../../core/http/ip-ranges.js';
import { McpError } from './mcp-error.js';

/** Внутренние домены, которые не должны получать ключ сервера. */
const PRIVATE_HOST_SUFFIXES = ['.localhost', '.local', '.internal'];

/**
 * Имена, которые нормализуются в loopback (Docker пишет их в `/etc/hosts`):
 * `localhost` и `localhost.` (FQDN-вид), `ip6-localhost`/`ip6-loopback` из
 * Alpine-образов, `localhost.localdomain` из старых дистрибутивов.
 */
const LOOPBACK_HOSTS = new Set([
  'localhost',
  'ip6-localhost',
  'ip6-loopback',
  'localhost.localdomain',
]);

/**
 * Гвард адреса MCP-сервера: разрешены только `https`, порт 443 и публичный хост.
 * Дополняется закреплённым DNS-резолвом на уровне транспорта (`core/http/ssrf-fetch.ts`).
 */
export function assertAllowedEndpoint(raw: string): void {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new McpError('Адрес MCP-сервера некорректен', 'transport', 'url');
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new McpError(
      'MCP-сервер доступен только по https без логина и пароля',
      'transport',
      'url',
    );
  }
  if (url.port && url.port !== '443') {
    throw new McpError('MCP-сервер доступен только на порту 443', 'transport', 'url');
  }
  // Точка в конце — валидный FQDN-вид (`localhost.` = `localhost`), поэтому
  // нормализуем её ДО сравнений: иначе `https://localhost./` проходил гвард
  // и резолвился в loopback (находка security-ревью 17.11.2026).
  const host = url.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  if (
    LOOPBACK_HOSTS.has(host) ||
    PRIVATE_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix)) ||
    isPrivateAddress(host) ||
    embedsPrivateIpv4(host)
  ) {
    throw new McpError(
      'Адрес MCP-сервера указывает во внутреннюю сеть',
      'transport',
      'private_address',
    );
  }
  // Односоставное имя (`https://api/mcp`) резолвится docker/corporate DNS во
  // внутренний сервис: публичный хост обязан быть полным доменным именем
  // (находка security-ревью #901).
  if (!host.includes('.')) {
    throw new McpError(
      'Адрес MCP-сервера должен быть полным доменным именем',
      'transport',
      'private_address',
    );
  }
}

/**
 * Приватный IPv4, зашитый в имя хоста: сервисы вида `nip.io`/`sslip.io`
 * раздают DNS-имена на любой адрес (`10.0.0.1.nip.io` = `10.0.0.1`). Ищем
 * четыре подряд числовых метки и проверяем их как IP — так закрывается класс
 * «публичное имя → внутренний адрес» без чёрного списка сервисов.
 */
function embedsPrivateIpv4(host: string): boolean {
  const labels = host.split('.');
  for (let index = 0; index + 3 < labels.length; index += 1) {
    const candidate = labels.slice(index, index + 4);
    if (!candidate.every((label) => /^\d{1,3}$/.test(label) && Number(label) <= 255)) continue;
    const address = candidate.map(Number).join('.');
    if (isIP(address) === 4 && isPrivateAddress(address)) return true;
  }
  return false;
}

/** Проверка IP-литерала (IPv4/IPv6, включая NAT64/6to4/Teredo/mapped) на приватные диапазоны. */
export function isPrivateAddress(host: string): boolean {
  const cleaned = host
    .trim()
    .replace(/^\[|\]$/g, '')
    .split('%')[0]!;
  if (isIP(cleaned) === 0) return false;
  return isPrivateIpAddress(cleaned);
}
