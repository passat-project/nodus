import {
  createPrivateKey,
  createPublicKey,
  hkdfSync,
  sign as cryptoSign,
  verify as cryptoVerify,
  type KeyObject,
} from 'node:crypto';
import type { FileServersPolicySnapshot } from '@nodus/contracts';

/** Срок действия подписанного снимка списка файловых серверов (24 часа). */
const POLICY_SNAPSHOT_TTL_SECONDS = 24 * 60 * 60;
/** DER-префикс PKCS#8 приватного ключа Ed25519 (RFC 8410, 16 байт перед 32-байтным seed). */
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
/** Соль и контекст HKDF для детерминированного вывода пары ключей политики десктопа. */
const HKDF_SALT = 'nodus-desktop-policy-salt-v1';
const HKDF_INFO = 'nodus-desktop-policy-ed25519-v1';

interface DerivedKeyPair {
  secretFingerprint: string;
  privateKey: KeyObject;
  publicKey: KeyObject;
  publicKeyBase64: string;
}

/** Кэш выведенной пары ключей Ed25519 (пересчитывается при смене секрета в тестах). */
let cachedKeyPair: DerivedKeyPair | null = null;

/** Возвращает исходный секрет для вывода ключа подписи политики десктопа. */
function resolveSigningSecret(): string {
  const explicit = process.env.DESKTOP_POLICY_SIGNING_SECRET?.trim();
  if (explicit) return explicit;
  const jwt = process.env.JWT_SECRET?.trim();
  if (jwt) return jwt;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('JWT_SECRET или DESKTOP_POLICY_SIGNING_SECRET обязателен в production');
  }
  return 'nodus-dev-desktop-policy-signing-secret';
}

/** Детерминированно выводит пару ключей Ed25519 из секрета сервера. */
function getDesktopPolicyKeyPair(): DerivedKeyPair {
  const secret = resolveSigningSecret();
  if (cachedKeyPair && cachedKeyPair.secretFingerprint === secret) {
    return cachedKeyPair;
  }
  const seed = Buffer.from(hkdfSync('sha256', secret, HKDF_SALT, HKDF_INFO, 32));
  const privateKey = createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]),
    format: 'der',
    type: 'pkcs8',
  });
  const publicKey = createPublicKey(privateKey);
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  const rawPublicKey = spki.subarray(spki.length - 32);
  cachedKeyPair = {
    secretFingerprint: secret,
    privateKey,
    publicKey,
    publicKeyBase64: rawPublicKey.toString('base64'),
  };
  return cachedKeyPair;
}

/** Возвращает сырой 32-байтный публичный ключ Ed25519 в base64 для `GET /api/v1/desktop/config`. */
export function getDesktopPolicyPublicKeyBase64(): string {
  return getDesktopPolicyKeyPair().publicKeyBase64;
}

/**
 * Подписывает список разрешённых файловых серверов приватным ключом Ed25519.
 * Оболочка проверяет подпись по `policyPublicKey`, полученному напрямую с `portal_root`,
 * и использует только подтверждённый список (без доверия IPC-аргументам веб-страницы).
 */
export function signFileServersPolicy(
  servers: readonly string[],
  nowSec: number = Math.floor(Date.now() / 1000),
): FileServersPolicySnapshot {
  const { privateKey } = getDesktopPolicyKeyPair();
  const payload = Buffer.from(
    JSON.stringify({
      v: 1,
      servers: [...servers],
      iat: nowSec,
      exp: nowSec + POLICY_SNAPSHOT_TTL_SECONDS,
    }),
    'utf8',
  ).toString('base64url');
  const signature = cryptoSign(null, Buffer.from(payload, 'utf8'), privateKey).toString(
    'base64url',
  );
  return { payload, signature };
}

/** Проверяет подпись снимка политики тем же публичным ключом (для unit-тестов и самопроверки). */
export function verifyFileServersPolicySnapshot(snapshot: FileServersPolicySnapshot): boolean {
  const { publicKey } = getDesktopPolicyKeyPair();
  return cryptoVerify(
    null,
    Buffer.from(snapshot.payload, 'utf8'),
    publicKey,
    Buffer.from(snapshot.signature, 'base64url'),
  );
}
