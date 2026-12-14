/**
 * Хелперы формирования и проверки физических ключей контентно-адресуемого
 * хранилища (CAS) в бакете SILO (ADR-0068, #1504).
 *
 * Все ключи живут под управляемым префиксом `files/` (`S3_MANAGED_PREFIX`),
 * поэтому автоматически покрываются политикой `minio-init` и сверкой сирот
 * `StorageS3OrphansService`.
 */

/** SHA-256 пустого файла (0 байт) — инвариант для zero-length проверки. */
export const EMPTY_CONTENT_SHA256 =
  'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

/** Формат нормализованного SHA-256 в нижнем регистре (64 hex-символа). */
export const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

/** Безопасный идентификатор сегмента ключа (UUID / slug без разделителей пути). */
const SAFE_KEY_SEGMENT_RE = /^[0-9a-zA-Z_-]{1,128}$/;

/** Префикс неизменяемых контентных блобов в бакете SILO. */
export const BLOB_KEY_PREFIX = 'files/blobs/';

/** Префикс временных staging-объектов потоковой загрузки (> 4 МиБ). */
export const STAGING_KEY_PREFIX = 'files/staging/';

/**
 * Формирует поколенческий ключ контентного блоба `files/blobs/<aa>/<bb>/<sha256>-<blobId>`.
 * Уникальный `<blobId>` гарантирует, что физическое удаление старого поколения блоба
 * никогда не заденет новый блоб того же `sha256`, загруженный параллельно.
 */
export function buildBlobStorageKey(sha256: string, blobId: string): string {
  if (!SHA256_HEX_RE.test(sha256)) {
    throw new Error(`Invalid sha256 hex digest for blob storage key: ${sha256}`);
  }
  if (!SAFE_KEY_SEGMENT_RE.test(blobId)) {
    throw new Error(`Invalid blobId segment for blob storage key: ${blobId}`);
  }
  const shard1 = sha256.slice(0, 2);
  const shard2 = sha256.slice(2, 4);
  return `${BLOB_KEY_PREFIX}${shard1}/${shard2}/${sha256}-${blobId}`;
}

/**
 * Формирует временный ключ для потоковой заливки крупного файла до вычисления SHA-256:
 * `files/staging/<uploadId>`.
 */
export function buildStagingKey(uploadId: string): string {
  if (!SAFE_KEY_SEGMENT_RE.test(uploadId)) {
    throw new Error(`Invalid uploadId segment for staging key: ${uploadId}`);
  }
  return `${STAGING_KEY_PREFIX}${uploadId}`;
}

/** Проверяет, принадлежит ли ключ зоне неизменяемых контентных блобов. */
export function isBlobStorageKey(key: string): boolean {
  return key.startsWith(BLOB_KEY_PREFIX);
}

/** Проверяет, принадлежит ли ключ зоне временных staging-объектов. */
export function isStagingKey(key: string): boolean {
  return key.startsWith(STAGING_KEY_PREFIX);
}
