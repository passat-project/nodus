import dns from 'node:dns/promises';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { isLinkLocalOrZeroIpAddress, isPrivateIpAddress } from './ip-ranges.js';
import { createPinnedLookup, pinnedFetch, SsrfBlockedError } from './ssrf-fetch.js';

/** Тесты классификатора IP и pinned-DNS резолвера (защита сетевого контура). */
describe('core/http/ip-ranges', () => {
  it('распознаёт приватные, зарезервированные и туннельные IPv4/IPv6 диапазоны', () => {
    const blocked = [
      '127.0.0.1',
      '10.0.0.5',
      '172.16.10.1',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '198.18.0.1',
      '198.51.100.1',
      '203.0.113.10',
      '0.0.0.0',
      '::1',
      '::',
      'fe80::1',
      'fc00::1',
      'fd12:3456::1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
      '64:ff9b::10.0.0.1',
      '64:ff9b:1::1',
      '2002:0a00:0001::1',
      '2001:0000:4136:e378::1',
    ];
    for (const ip of blocked) {
      expect(isPrivateIpAddress(ip), ip).toBe(true);
    }
    expect(isPrivateIpAddress('93.184.216.34')).toBe(false);
    expect(isPrivateIpAddress('8.8.8.8')).toBe(false);
    expect(isPrivateIpAddress('2001:4860:4860::8888')).toBe(false);
  });

  it('отдельно выделяет link-local и нулевые адреса', async () => {
    expect(isLinkLocalOrZeroIpAddress('169.254.169.254')).toBe(true);
    expect(isLinkLocalOrZeroIpAddress('0.0.0.0')).toBe(true);
    expect(isLinkLocalOrZeroIpAddress('fe80::1')).toBe(true);
    expect(isLinkLocalOrZeroIpAddress('::ffff:169.254.169.254')).toBe(true);
    expect(isLinkLocalOrZeroIpAddress('::ffff:0:169.254.169.254')).toBe(true);
    expect(isLinkLocalOrZeroIpAddress('64:ff9b::169.254.169.254')).toBe(true);
    expect(isLinkLocalOrZeroIpAddress('127.0.0.1')).toBe(false);
    expect(isLinkLocalOrZeroIpAddress('192.168.1.10')).toBe(false);
    await expect(pinnedFetch('http://169.254.169.254/latest/meta-data')).rejects.toBeInstanceOf(
      SsrfBlockedError,
    );
    await expect(pinnedFetch('http://127.0.0.1:5432/')).rejects.toBeInstanceOf(SsrfBlockedError);
  });
});

describe('core/http/ssrf-fetch createPinnedLookup', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('отклоняет хост, если DNS вернул приватный адрес (public mode)', async () => {
    vi.spyOn(dns, 'resolve4').mockResolvedValueOnce(['127.0.0.1']);
    vi.spyOn(dns, 'resolve6').mockRejectedValueOnce(new Error('ENODATA'));
    const lookup = createPinnedLookup({ allowPrivate: false });
    await expect(
      new Promise((resolve, reject) => {
        void lookup('rebind.example', {}, (err, addresses) => {
          if (err) reject(err);
          else resolve(addresses);
        });
      }),
    ).rejects.toBeInstanceOf(SsrfBlockedError);
  });

  it('в allowPrivate-режиме разрешает приватный адрес, но блокирует link-local/metadata', async () => {
    vi.spyOn(dns, 'lookup').mockResolvedValueOnce([
      { address: '192.168.1.50', family: 4 },
    ] as never);
    const lookup = createPinnedLookup({ allowPrivate: true });
    const addresses = await new Promise<{ address: string; family: number }[]>(
      (resolve, reject) => {
        void lookup('ollama.local', {}, (err, list) => {
          if (err) reject(err);
          else resolve(list);
        });
      },
    );
    expect(addresses).toEqual([{ address: '192.168.1.50', family: 4 }]);

    vi.spyOn(dns, 'lookup').mockResolvedValueOnce([
      { address: '169.254.169.254', family: 4 },
    ] as never);
    await expect(
      new Promise((resolve, reject) => {
        void lookup('meta.local', {}, (err, list) => {
          if (err) reject(err);
          else resolve(list);
        });
      }),
    ).rejects.toBeInstanceOf(SsrfBlockedError);
  });

  it('проверяет IP-литералы напрямую и обрабатывает ENOTFOUND / публичный DNS', async () => {
    const publicLookup = createPinnedLookup({ allowPrivate: false });
    await expect(
      new Promise((resolve, reject) => {
        void publicLookup('10.0.0.1', {}, (err, list) => {
          if (err) reject(err);
          else resolve(list);
        });
      }),
    ).rejects.toBeInstanceOf(SsrfBlockedError);

    const directPublic = await new Promise<{ address: string; family: number }[]>(
      (resolve, reject) => {
        void publicLookup('8.8.8.8', {}, (err, list) => {
          if (err) reject(err);
          else resolve(list);
        });
      },
    );
    expect(directPublic).toEqual([{ address: '8.8.8.8', family: 4 }]);

    vi.spyOn(dns, 'resolve4').mockResolvedValueOnce(['93.184.216.34']);
    vi.spyOn(dns, 'resolve6').mockRejectedValueOnce(new Error('ENODATA'));
    const resolvedPublic = await new Promise<{ address: string; family: number }[]>(
      (resolve, reject) => {
        void publicLookup('example.com', {}, (err, list) => {
          if (err) reject(err);
          else resolve(list);
        });
      },
    );
    expect(resolvedPublic).toEqual([{ address: '93.184.216.34', family: 4 }]);

    vi.spyOn(dns, 'resolve4').mockRejectedValueOnce(new Error('ENOTFOUND'));
    vi.spyOn(dns, 'resolve6').mockRejectedValueOnce(new Error('ENOTFOUND'));
    await expect(
      new Promise((resolve, reject) => {
        void publicLookup('missing.invalid', {}, (err, list) => {
          if (err) reject(err);
          else resolve(list);
        });
      }),
    ).rejects.toMatchObject({ code: 'ENOTFOUND' });
    await expect(pinnedFetch('http://169.254.169.254/latest/meta-data')).rejects.toBeInstanceOf(
      SsrfBlockedError,
    );
    await expect(pinnedFetch('http://127.0.0.1:5432/')).rejects.toBeInstanceOf(SsrfBlockedError);
  });
});
