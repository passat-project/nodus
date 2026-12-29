import { isIP } from 'node:net';

/**
 * Строгий парсер и матчер доверенных IP/CIDR-подсетей для «Режима администратора» (#2018).
 * Поддерживает IPv4 (`172.16.0.0/12`, одиночный `172.16.9.5` как `/32`), IPv6 (`fd00::/8`,
 * `::1` как `/128`) и автоматически разворачивает IPv4-mapped IPv6 (`::ffff:172.16.9.5`).
 */

/** Разобранная запись CIDR-подсети (IPv4 как uint32 или IPv6 как bigint 128 бит). */
export type ParsedCidr =
  | { readonly version: 4; readonly network: number; readonly mask: number; readonly raw: string }
  | { readonly version: 6; readonly network: bigint; readonly mask: bigint; readonly raw: string };

/** Снимает зону `%eth0`, скобки и разворачивает IPv4-mapped IPv6 (`::ffff:a.b.c.d` → `a.b.c.d`). */
export function normalizeIpAddress(raw: string): string {
  let ip = raw.trim().toLowerCase();
  if (ip.startsWith('[') && ip.endsWith(']')) {
    ip = ip.slice(1, -1);
  }
  const zoneIdx = ip.indexOf('%');
  if (zoneIdx !== -1) {
    ip = ip.slice(0, zoneIdx);
  }
  if (ip.startsWith('::ffff:')) {
    const mapped = ip.slice(7);
    if (isIP(mapped) === 4) {
      return mapped;
    }
  }
  return ip;
}

/** Преобразует валидный IPv4-адрес в беззнаковое 32-битное число. */
function parseIpv4ToUint32(ip: string): number | null {
  if (isIP(ip) !== 4) return null;
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    const octet = Number(part);
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) return null;
    value = ((value << 8) | octet) >>> 0;
  }
  return value;
}

/** Преобразует валидный IPv6-адрес в 128-битный bigint (с поддержкой `::` и хвостового IPv4). */
function parseIpv6ToBigInt(ip: string): bigint | null {
  if (isIP(ip) !== 6) return null;
  let normalized = ip;
  // Хвостовой IPv4 в IPv6 (например `::ffff:192.0.2.128` или `2001:db8::192.0.2.1`).
  const lastColon = normalized.lastIndexOf(':');
  const tail = lastColon !== -1 ? normalized.slice(lastColon + 1) : '';
  if (tail.includes('.')) {
    const v4 = parseIpv4ToUint32(tail);
    if (v4 === null) return null;
    const hi = ((v4 >>> 16) & 0xffff).toString(16);
    const lo = (v4 & 0xffff).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = normalized.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 0) return null;
  const groups = [...left, ...Array<string>(missing).fill('0'), ...right];
  if (groups.length !== 8) return null;
  let result = 0n;
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(group)) return null;
    result = (result << 16n) | BigInt(parseInt(group, 16));
  }
  return result;
}

/** Разбирает одну запись IP или CIDR (`172.16.0.0/12`, `10.0.0.5`, `::1`, `fd00::/8`). */
export function parseCidrEntry(rawEntry: string): ParsedCidr | null {
  const trimmed = rawEntry.trim();
  if (!trimmed) return null;
  const slashIdx = trimmed.indexOf('/');
  const ipPart = normalizeIpAddress(slashIdx === -1 ? trimmed : trimmed.slice(0, slashIdx));
  const prefixPart = slashIdx === -1 ? null : trimmed.slice(slashIdx + 1).trim();

  const version = isIP(ipPart);
  if (version === 4) {
    const prefix = prefixPart === null ? 32 : Number(prefixPart);
    if (
      prefixPart !== null &&
      (!/^\d+$/.test(prefixPart) || !Number.isInteger(prefix) || prefix < 0 || prefix > 32)
    ) {
      return null;
    }
    const addr = parseIpv4ToUint32(ipPart);
    if (addr === null) return null;
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    return { version: 4, network: (addr & mask) >>> 0, mask, raw: trimmed };
  }

  if (version === 6) {
    const prefix = prefixPart === null ? 128 : Number(prefixPart);
    if (
      prefixPart !== null &&
      (!/^\d+$/.test(prefixPart) || !Number.isInteger(prefix) || prefix < 0 || prefix > 128)
    ) {
      return null;
    }
    const addr = parseIpv6ToBigInt(ipPart);
    if (addr === null) return null;
    const allOnes = (1n << 128n) - 1n;
    const mask = prefix === 0 ? 0n : (allOnes << BigInt(128 - prefix)) & allOnes;
    return { version: 6, network: addr & mask, mask, raw: trimmed };
  }

  return null;
}

/** Разбирает CSV-список `ADMIN_ALLOWED_CIDRS`. При ошибке возвращает `{ ok: false, invalid }`. */
export function parseCidrList(
  raw: string | undefined,
): { ok: true; cidrs: ParsedCidr[] } | { ok: false; invalid: string } {
  if (!raw || !raw.trim()) return { ok: true, cidrs: [] };
  const cidrs: ParsedCidr[] = [];
  for (const part of raw.split(',')) {
    const entry = part.trim();
    if (!entry) continue;
    const parsed = parseCidrEntry(entry);
    if (!parsed) return { ok: false, invalid: entry };
    cidrs.push(parsed);
  }
  // Непустая строка без единого валидного CIDR (например `","` или `" , "`) — ошибка конфигурации.
  if (cidrs.length === 0) return { ok: false, invalid: raw };
  return { ok: true, cidrs };
}

/**
 * Проверяет, разрешён ли IP клиента для «Режима администратора».
 * Пустой список `allowedCidrs` означает «без сетевых ограничений» (dev/песочница/переходный режим).
 */
export function isIpAllowedForAdmin(
  rawIp: string | undefined | null,
  allowedCidrs: readonly ParsedCidr[],
): boolean {
  if (allowedCidrs.length === 0) return true;
  if (!rawIp) return false;
  const ip = normalizeIpAddress(rawIp);
  const version = isIP(ip);
  if (version === 4) {
    const addr = parseIpv4ToUint32(ip);
    if (addr === null) return false;
    return allowedCidrs.some((c) => c.version === 4 && (addr & c.mask) >>> 0 === c.network);
  }
  if (version === 6) {
    const addr = parseIpv6ToBigInt(ip);
    if (addr === null) return false;
    return allowedCidrs.some((c) => c.version === 6 && (addr & c.mask) === c.network);
  }
  return false;
}
