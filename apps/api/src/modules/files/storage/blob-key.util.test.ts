import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import {
  BLOB_KEY_PREFIX,
  EMPTY_CONTENT_SHA256,
  SHA256_HEX_RE,
  STAGING_KEY_PREFIX,
  buildBlobStorageKey,
  buildStagingKey,
  isBlobStorageKey,
  isStagingKey,
} from './blob-key.util.js';

const SAMPLE_SHA256 = createHash('sha256').update('nodus-cas-sample').digest('hex');
const SAMPLE_BLOB_ID = '550e8400-e29b-41d4-a716-446655440000';

describe('blob-key.util (#1504)', () => {
  it('EMPTY_CONTENT_SHA256 совпадает со стандартным SHA-256 пустого буфера', () => {
    const actual = createHash('sha256').update(Buffer.alloc(0)).digest('hex');
    expect(EMPTY_CONTENT_SHA256).toBe(actual);
    expect(SHA256_HEX_RE.test(EMPTY_CONTENT_SHA256)).toBe(true);
  });

  it('buildBlobStorageKey строит поколенческий ключ с двухуровневым шардированием под files/blobs/', () => {
    const key = buildBlobStorageKey(SAMPLE_SHA256, SAMPLE_BLOB_ID);
    const expected = `${BLOB_KEY_PREFIX}${SAMPLE_SHA256.slice(0, 2)}/${SAMPLE_SHA256.slice(2, 4)}/${SAMPLE_SHA256}-${SAMPLE_BLOB_ID}`;
    expect(key).toBe(expected);
    expect(key.startsWith('files/')).toBe(true);
    expect(isBlobStorageKey(key)).toBe(true);
    expect(isStagingKey(key)).toBe(false);
  });

  it('buildBlobStorageKey отвергает невалидный sha256 или небезопасный blobId', () => {
    expect(() => buildBlobStorageKey('not-a-hash', SAMPLE_BLOB_ID)).toThrow();
    expect(() => buildBlobStorageKey(SAMPLE_SHA256.toUpperCase(), SAMPLE_BLOB_ID)).toThrow();
    expect(() => buildBlobStorageKey(SAMPLE_SHA256, '../escape')).toThrow();
    expect(() => buildBlobStorageKey(SAMPLE_SHA256, '')).toThrow();
  });

  it('buildStagingKey строит временный ключ под files/staging/ и проверяет сегмент', () => {
    const key = buildStagingKey(SAMPLE_BLOB_ID);
    expect(key).toBe(`${STAGING_KEY_PREFIX}${SAMPLE_BLOB_ID}`);
    expect(key.startsWith('files/')).toBe(true);
    expect(isStagingKey(key)).toBe(true);
    expect(isBlobStorageKey(key)).toBe(false);
    expect(() => buildStagingKey('a/b')).toThrow();
    expect(() => buildStagingKey('..')).toThrow();
  });
});
