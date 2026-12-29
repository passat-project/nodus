import { describe, expect, it } from 'vitest';

import { isIpAllowedForAdmin, normalizeIpAddress, parseCidrList } from './cidr-matcher.js';
import { createEmptySecuritySlot, RequestSecurityContext } from './request-security-context.js';

describe('cidr-matcher (#2018)', () => {
  it('нормализует IPv4-mapped IPv6 и зоны', () => {
    expect(normalizeIpAddress('::ffff:172.16.9.5')).toBe('172.16.9.5');
    expect(normalizeIpAddress('[::1]')).toBe('::1');
    expect(normalizeIpAddress('fe80::1%eth0')).toBe('fe80::1');
  });

  it('разбирает IPv4/IPv6 CIDR и одиночные IP, отвергает мусор', () => {
    const ok = parseCidrList('172.16.0.0/12, 10.20.30.40, fd00::/8, ::1');
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.cidrs).toHaveLength(4);
      expect(isIpAllowedForAdmin('::ffff:172.16.9.78', ok.cidrs)).toBe(true);
      expect(isIpAllowedForAdmin('10.20.30.40', ok.cidrs)).toBe(true);
      expect(isIpAllowedForAdmin('10.20.30.41', ok.cidrs)).toBe(false);
      expect(isIpAllowedForAdmin('8.8.8.8', ok.cidrs)).toBe(false);
      expect(isIpAllowedForAdmin('fd12::abcd', ok.cidrs)).toBe(true);
      expect(isIpAllowedForAdmin('::1', ok.cidrs)).toBe(true);
    }

    const bad = parseCidrList('172.16.0.0/33');
    expect(bad).toEqual({ ok: false, invalid: '172.16.0.0/33' });
  });

  it('пустой список разрешает любой IP (dev/песочница)', () => {
    const empty = parseCidrList('');
    expect(empty.ok).toBe(true);
    if (empty.ok) {
      expect(isIpAllowedForAdmin('203.0.113.5', empty.cidrs)).toBe(true);
    }
  });
});

describe('RequestSecurityContext (#2018)', () => {
  it('изолирует параллельные HTTP-запросы без протечки прав между слотами', async () => {
    const adminTask = RequestSecurityContext.run(createEmptySecuritySlot(), async () => {
      RequestSecurityContext.populate({
        userId: 'admin-1',
        sessionId: 'sid-admin',
        adminMode: true,
        supervision: true,
      });
      await new Promise((r) => setTimeout(r, 15));
      return RequestSecurityContext.current();
    });

    const userTask = RequestSecurityContext.run(createEmptySecuritySlot(), async () => {
      RequestSecurityContext.populate({
        userId: 'user-2',
        sessionId: 'sid-user',
        adminMode: false,
        supervision: false,
      });
      await new Promise((r) => setTimeout(r, 5));
      return RequestSecurityContext.current();
    });

    const [adminSlot, userSlot] = await Promise.all([adminTask, userTask]);
    expect(adminSlot).toMatchObject({ userId: 'admin-1', adminMode: true, supervision: true });
    expect(userSlot).toMatchObject({ userId: 'user-2', adminMode: false, supervision: false });
    expect(RequestSecurityContext.current()).toBeUndefined();
  });
});
