import { jwtVerify } from 'jose';

/** Идентичность соединения из access-токена apps/api (payload: sub/sid/exp/iat). */
export interface GatewayIdentity {
  userId: string;
  sid: string | null;
  /** Момент выпуска (секунды epoch) — стоп-лист API (#333/#101). */
  issuedAtSeconds: number | undefined;
  /** Момент истечения access-JWT (секунды epoch) — принудительное обновление на живом WS (W1-04). */
  expiresAtSeconds: number | undefined;
}

/**
 * Верификатор access-JWT хендшейка: строго HS256, тот же JWT_SECRET, что у apps/api.
 * exp проверяется на хендшейке и периодически на открытых сокетах (W1-04).
 */
export type AccessTokenVerifier = (token: unknown) => Promise<GatewayIdentity | null>;

export function createAccessTokenVerifier(secret: string): AccessTokenVerifier {
  const key = new TextEncoder().encode(secret);
  return async (token: unknown) => {
    if (typeof token !== 'string' || token.length === 0) {
      return null;
    }
    try {
      const { payload } = await jwtVerify(token, key, { algorithms: ['HS256'] });
      const userId = payload.sub;
      if (typeof userId !== 'string' || userId.length === 0) {
        return null;
      }
      return {
        userId,
        sid: typeof payload.sid === 'string' ? payload.sid : null,
        issuedAtSeconds: typeof payload.iat === 'number' ? payload.iat : undefined,
        expiresAtSeconds: typeof payload.exp === 'number' ? payload.exp : undefined,
      };
    } catch {
      return null; // подпись, срок или формат — любой отказ означает анонима
    }
  };
}
