import { describe, expect, it } from 'vitest';

import { IMMUTABLE_MEDIA_BUCKET_SECONDS, SignedUrlService } from './signed-url.service.js';

const ENV = { STORAGE_URL_SECRET: 'test-secret-32-chars-aaaaaaaaaaaa' };

describe('SignedUrlService (#57, ADR-0013)', () => {
  it('подпись проходит проверку и даёт относительный url того же origin', () => {
    const service = new SignedUrlService(ENV);
    const { exp, sig } = service.sign('file-1');
    expect(service.verify('file-1', exp, sig)).toBe(true);
    const url = service.fileContentUrl('file-1');
    expect(url).toMatch(/^\/api\/v1\/files\/file-1\/content\?exp=\d+&sig=[0-9a-f]{64}$/);
  });

  it('подпись другого ресурса не проходит (виза — на конкретный файл)', () => {
    const service = new SignedUrlService(ENV);
    const { exp, sig } = service.sign('file-1');
    expect(service.verify('file-2', exp, sig)).toBe(false);
  });

  it('истёкшая подпись не проходит', () => {
    const service = new SignedUrlService({
      ...ENV,
      STORAGE_URL_TTL_SECONDS: '60',
    });
    const { exp, sig } = service.sign('file-1');
    expect(service.verify('file-1', exp - 120, sig)).toBe(false);
    expect(service.verify('file-1', exp, sig)).toBe(true);
  });

  it('мусорная подпись отклоняется без исключений', () => {
    const service = new SignedUrlService(ENV);
    const { exp } = service.sign('file-1');
    expect(service.verify('file-1', exp, '')).toBe(false);
    expect(service.verify('file-1', exp, 'zz'.repeat(32))).toBe(false);
    expect(service.verify('file-1', Number.NaN, 'a'.repeat(64))).toBe(false);
  });

  it('секрет < 32 символов — понятная ошибка (fail-fast)', () => {
    expect(() => new SignedUrlService({ STORAGE_URL_SECRET: 'short' })).toThrow(
      /STORAGE_URL_SECRET/,
    );
  });

  it('бакет exp: повторные подписи того же ресурса идентичны (#150)', () => {
    const service = new SignedUrlService(ENV);
    // В пределах часового бакета URL стабилен — кэш браузера попадает.
    const urls = new Set(Array.from({ length: 5 }, () => service.fileContentUrl('file-1')));
    expect(urls.size).toBe(1);
  });

  it('бакет exp: по умолчанию 1 ч, суточный бакет только opt-in и ограничен <= ttl (#1431)', () => {
    const service = new SignedUrlService(ENV);
    const { exp } = service.sign('file-1');
    expect(exp % 3_600).toBe(0);
    // Opt-in 24ч бакет для неизменяемых аватарок/стикеров/миниатюр.
    const avatarUrl = service.fileContentUrl('file-1', {
      bucketSeconds: IMMUTABLE_MEDIA_BUCKET_SECONDS,
    });
    const avatarExp = Number(new URL(avatarUrl, 'http://portal').searchParams.get('exp'));
    expect(avatarExp % 86_400).toBe(0);
    // При уменьшенном STORAGE_URL_TTL_SECONDS бакет сжимается до ttl и не раздувает срок жизни.
    const short = new SignedUrlService({ ...ENV, STORAGE_URL_TTL_SECONDS: '60' });
    const { exp: shortExp } = short.sign('file-1', undefined, IMMUTABLE_MEDIA_BUCKET_SECONDS);
    expect(shortExp % 60).toBe(0);
    const shortRemaining = shortExp - Math.floor(Date.now() / 1000);
    expect(shortRemaining).toBeGreaterThanOrEqual(60);
    expect(shortRemaining).toBeLessThanOrEqual(120);
  });

  it('office=1 входит в подпись: обычная ссылка флаг не принимает (#1007)', () => {
    const service = new SignedUrlService(ENV);
    const parse = (url: string) => new URL(url, 'http://portal');

    const plain = parse(service.fileContentUrl('file-1'));
    expect(plain.searchParams.get('office')).toBeNull();
    const plainExp = Number(plain.searchParams.get('exp'));
    const plainSig = plain.searchParams.get('sig') ?? '';
    expect(service.verify('file-1', plainExp, plainSig)).toBe(true);
    // Добавить office=1 к обычной ссылке нельзя — подпись другого ресурса.
    expect(service.verify('file-1:office', plainExp, plainSig)).toBe(false);

    const office = parse(service.fileContentUrl('file-1', { office: true }));
    expect(office.searchParams.get('office')).toBe('1');
    const officeExp = Number(office.searchParams.get('exp'));
    const officeSig = office.searchParams.get('sig') ?? '';
    expect(service.verify('file-1:office', officeExp, officeSig)).toBe(true);
    expect(service.verify('file-1', officeExp, officeSig)).toBe(false);
  });

  it('version и короткий ttlSeconds закрепляют ?v= и не раздувают exp до часа (SEC-07)', () => {
    const service = new SignedUrlService(ENV);
    const url = service.fileContentUrl('file-1', { version: 3, ttlSeconds: 1_800 });
    const parsed = new URL(url, 'http://portal');
    expect(parsed.searchParams.get('v')).toBe('3');
    const exp = Number(parsed.searchParams.get('exp'));
    const sig = parsed.searchParams.get('sig') ?? '';
    expect(exp % 300).toBe(0);
    const remaining = exp - Math.floor(Date.now() / 1000);
    expect(remaining).toBeGreaterThanOrEqual(1_800);
    expect(remaining).toBeLessThanOrEqual(2_100);
    expect(service.verify('file-1:v3', exp, sig)).toBe(true);
    expect(service.verify('file-1:v4', exp, sig)).toBe(false);
    expect(service.verify('file-1', exp, sig)).toBe(false);
  });
});
