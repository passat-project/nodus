import { describe, expect, it } from 'vitest';

import {
  getDesktopPolicyPublicKeyBase64,
  signFileServersPolicy,
  verifyFileServersPolicySnapshot,
} from './desktop-policy-signer.js';

describe('desktop-policy-signer', () => {
  it('выдаёт 32-байтный Ed25519 публичный ключ и подписывает снимок серверов', () => {
    const pubB64 = getDesktopPolicyPublicKeyBase64();
    expect(Buffer.from(pubB64, 'base64').length).toBe(32);

    const snapshot = signFileServersPolicy(['\\\\FS01\\Projects'], 1_700_000_000);
    expect(verifyFileServersPolicySnapshot(snapshot)).toBe(true);

    const decoded = JSON.parse(Buffer.from(snapshot.payload, 'base64url').toString('utf8')) as {
      v: number;
      servers: string[];
      iat: number;
      exp: number;
    };
    expect(decoded).toEqual({
      v: 1,
      servers: ['\\\\FS01\\Projects'],
      iat: 1_700_000_000,
      exp: 1_700_086_400,
    });
  });

  it('отклоняет подменённый payload снимка', () => {
    const snapshot = signFileServersPolicy(['\\\\FS01\\Projects'], 1_700_000_000);
    const tampered = {
      ...snapshot,
      payload: Buffer.from(
        JSON.stringify({ v: 1, servers: ['\\\\EVIL\\Share'], iat: 1, exp: 9_999_999_999 }),
        'utf8',
      ).toString('base64url'),
    };
    expect(verifyFileServersPolicySnapshot(tampered)).toBe(false);
  });
});
