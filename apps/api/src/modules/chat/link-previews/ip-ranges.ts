/**
 * Приватные/зарезервированные диапазоны адресов (SSRF-гвард превью #212,
 * SEC-12): RFC1918, loopback, link-local (вкл. cloud-metadata 169.254.169.254),
 * ULA, IPv4-mapped/compatible в decimal и hex-форме (`::ffff:7f00:1`), NAT64
 * (`64:ff9b::/96`, `64:ff9b:1::/48`), 6to4 (`2002::/16`), Teredo (`2001::/32`),
 * discard (`100::/64`), site-local (`fec0::/10`), multicast, CGNAT, zero-network.
 * Любой нераспознанный адрес отклоняется (fail-closed).
 */

export function isPrivateIpAddress(ip: string): boolean {
  const cleaned = ip
    .trim()
    .replace(/^\[|\]$/g, '')
    .split('%')[0]!
    .toLowerCase();
  if (!cleaned) return true;
  if (cleaned.includes('.') && !cleaned.includes(':')) return isPrivateV4(cleaned);
  return isPrivateV6(cleaned);
}

/** Разворачивает IPv6-адрес (вкл. `::` и встроенный IPv4-хвост) в 8 16-битных групп. */
function parseIpv6Groups(normalized: string): number[] | null {
  let addr = normalized;
  // Встроенный IPv4 в хвосте (`::ffff:127.0.0.1` → `::ffff:7f00:1`).
  const lastColon = addr.lastIndexOf(':');
  if (lastColon !== -1 && addr.slice(lastColon + 1).includes('.')) {
    const v4 = parseV4Parts(addr.slice(lastColon + 1));
    if (!v4) return null;
    const hi = ((v4[0]! << 8) | v4[1]!).toString(16);
    const lo = ((v4[2]! << 8) | v4[3]!).toString(16);
    addr = `${addr.slice(0, lastColon)}:${hi}:${lo}`;
  }
  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const parsePart = (part: string): number[] | null => {
    if (!part) return [];
    const tokens = part.split(':');
    const out: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
      out.push(parseInt(token, 16));
    }
    return out;
  };
  const left = parsePart(halves[0]!);
  const right = halves.length === 2 ? parsePart(halves[1]!) : [];
  if (!left || !right) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...Array<number>(missing).fill(0), ...right];
}

/** Проверка IPv6-адреса по полным 8 группам (SEC-12). */
function isPrivateV6(normalized: string): boolean {
  const g = parseIpv6Groups(normalized);
  if (!g) return true; // невалидный IPv6 → fail-closed
  const allZeroPrefix6 =
    g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0;
  // Unspecified `::` и loopback `::1`
  if (allZeroPrefix6 && g[6] === 0 && (g[7] === 0 || g[7] === 1)) return true;
  // IPv4-compatible `::a.b.c.d` и IPv4-mapped `::ffff:a.b.c.d` / `::ffff:7f00:1`
  const isV4Mapped =
    g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff;
  if (allZeroPrefix6 || isV4Mapped) {
    return isPrivateV4Bytes(g[6]! >> 8, g[6]! & 0xff);
  }
  // IPv4-translated `::ffff:0:a.b.c.d` (RFC 2765)
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0) {
    return isPrivateV4Bytes(g[6]! >> 8, g[6]! & 0xff);
  }
  // NAT64 (`64:ff9b::/96` и локальный `64:ff9b:1::/48`) — трансляция в IPv4
  if (g[0] === 0x0064 && g[1] === 0xff9b) return true;
  // Discard-only `100::/64`
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;
  // Teredo `2001:0::/32` и 6to4 `2002::/16` (туннелирование IPv4 / SSRF-обходы)
  if (g[0] === 0x2001 && g[1] === 0x0000) return true;
  if (g[0] === 0x2002) return true;
  // Документация `2001:db8::/32`
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true;
  // ULA `fc00::/7`, link-local `fe80::/10`, deprecated site-local `fec0::/10`, multicast `ff00::/8`
  if ((g[0]! & 0xfe00) === 0xfc00) return true;
  if ((g[0]! & 0xffc0) === 0xfe80) return true;
  if ((g[0]! & 0xffc0) === 0xfec0) return true;
  if ((g[0]! & 0xff00) === 0xff00) return true;
  return false;
}

function parseV4Parts(ip: string): [number, number, number, number] | null {
  const raw = ip.split('.');
  if (raw.length !== 4) return null;
  const parts: number[] = [];
  for (const token of raw) {
    if (!/^\d{1,3}$/.test(token)) return null;
    const n = Number(token);
    if (n < 0 || n > 255) return null;
    parts.push(n);
  }
  return [parts[0]!, parts[1]!, parts[2]!, parts[3]!];
}

function isPrivateV4(ip: string): boolean {
  const parts = parseV4Parts(ip);
  if (!parts) return true;
  return isPrivateV4Bytes(parts[0], parts[1]);
}

function isPrivateV4Bytes(a: number, b: number): boolean {
  if (a === 0 || a === 10 || a === 127) return true; // this-host/RFC1918/loopback
  if (a === 169 && b === 254) return true; // link-local (cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 192 && b === 0) return true; // 192.0.0.0/24 + 192.0.2.0/24
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
  if (a >= 224) return true; // multicast + reserved
  return false;
}
