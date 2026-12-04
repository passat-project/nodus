import { describe, expect, it } from 'vitest';

import { isPrivateIpAddress } from './ip-ranges.js';

/** Unit-тесты полного IPv6-фильтра SSRF (SEC-12). */
describe('isPrivateIpAddress IPv6 hardening (SEC-12)', () => {
  it('блокирует IPv4-mapped hex, NAT64, 6to4, Teredo и невалидные адреса', () => {
    expect(isPrivateIpAddress('::ffff:7f00:1')).toBe(true);
    expect(isPrivateIpAddress('0:0:0:0:0:ffff:7f00:0001')).toBe(true);
    expect(isPrivateIpAddress('::ffff:a9fe:a9fe')).toBe(true);
    expect(isPrivateIpAddress('::ffff:0:127.0.0.1')).toBe(true);
    expect(isPrivateIpAddress('64:ff9b::7f00:1')).toBe(true);
    expect(isPrivateIpAddress('64:ff9b:1::10.0.0.1')).toBe(true);
    expect(isPrivateIpAddress('2002:7f00:0001::1')).toBe(true);
    expect(isPrivateIpAddress('2001:0::1')).toBe(true);
    expect(isPrivateIpAddress('0:0:0:0:0:0:0:1')).toBe(true);
    expect(isPrivateIpAddress('fec0::1')).toBe(true);
    expect(isPrivateIpAddress('not-an-ip')).toBe(true);
  });

  it('пропускает публичные IPv4 и IPv6 адреса', () => {
    expect(isPrivateIpAddress('1.1.1.1')).toBe(false);
    expect(isPrivateIpAddress('2606:4700:4700::1111')).toBe(false);
    expect(isPrivateIpAddress('2a00:1450:4001:828::200e')).toBe(false);
  });
});
